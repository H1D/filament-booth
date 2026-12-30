/**
 * Worker-side state of one print: the opened file, and the centreline built
 * from it. Opening a file, re-slicing it and asking for the lite mesh all
 * start from what is cached here, so nothing is parsed or sliced twice.
 */
import { DEFAULT_SLICE } from "../document";
import type { SliceSettings } from "../document";
import type { BeadMesh, Centreline, FilamentSlot, PrintSource, SlicedPrint } from "../print";
import { gcodeFromBgcode, isBgcode } from "./bgcode";
import { fromBin, thin } from "./centreline";
import { parse, type Run, type Toolpath } from "./gcode";
import { readHeader, readPalette } from "./header";
import { sliceModel } from "./slicer";
import { hiddenFaces, sweep, sweepWithFaces, type SweptFaces } from "./sweep";
import { gcodeFrom3mf, isZip } from "./threemf";
import { coverOfToolpathOnWorkers, coverOfToolpathParallel, evenLayers, shownRuns, tablesOf, wallsToCentreline } from "./toolpath";

export type Stage = "reading" | "slicing" | "parsing" | "walls" | "sweeping";

/** What the session needs of the job that runs it. */
export interface Job {
  signal: AbortSignal;
  stage(stage: Stage): void;
  /** Lets queued messages in, so a superseding request can abort this job, then throws if it did. */
  checkpoint(): Promise<void>;
}

interface Built {
  key: string;
  sliced: SlicedPrint;
  centreline: Centreline;
  /** Kept until hidden() has worked out the cover bits; none for a prebuilt centreline. */
  toolpath: Toolpath | null;
  /** shownRuns(toolpath), kept from the centreline for the cover test; let go with the toolpath. */
  shown?: Run[] | null;
  /** Per centreline point (cover.ts), until hidden() has turned them into the flags. */
  cover?: Uint8Array;
  /** The cover test, begun on its workers while the mesh is swept, for hidden() to finish. */
  coverWork?: Promise<Uint8Array>;
  /** Where the mesh's triangles came from, so hidden() marks them without sweeping again; let go after. */
  faces?: SweptFaces;
  hidden?: Uint8Array | null;
}

export interface Opened {
  sliced: SlicedPrint;
  mesh: BeadMesh;
}

/** The slice a source and settings ask for. G-code and .bin carry their own, so settings only matter to an STL. */
function keyOf(src: PrintSource, settings: SliceSettings): string {
  switch (src.kind) {
    case "stl": return `stl ${src.fileHash} ${JSON.stringify(settings)}`;
    case "gcode": return `gcode ${src.fileHash}`;
    case "bin": return `bin ${src.url}`;
  }
}

export class PrintSession {
  private src: PrintSource | null = null;
  private bytes: Promise<ArrayBuffer> | null = null;
  private built: Built | null = null;

  open(src: PrintSource, settings: SliceSettings, job: Job): Promise<Opened> {
    this.src = src;
    this.bytes = src.kind === "bin" ? null : src.file.arrayBuffer();
    this.bytes?.catch(() => undefined); // the job that awaits it reports the failure
    return this.mesh(src, settings, job);
  }

  reslice(settings: SliceSettings, job: Job): Promise<Opened> {
    const src = this.src;
    if (!src || src.kind !== "stl") return Promise.reject(new Error("only an opened STL can be re-sliced"));
    return this.mesh(src, settings, job);
  }

  /**
   * Per triangle of the mesh open or reslice last sent, 1 where no ray can reach the face
   * (cover.ts, BeadMesh.hidden); null for a prebuilt centreline. Worked out once, after which the
   * toolpath it needed is let go.
   */
  async hidden(job: Job): Promise<Uint8Array | null> {
    const built = this.built;
    if (!built) return null;
    if (built.hidden !== undefined) return built.hidden;
    await job.checkpoint();
    if (built.toolpath) {
      // Begun while the mesh was swept; a superseded open's work is done again here.
      const begun = built.coverWork;
      built.coverWork = undefined;
      const early = begun ? await begun.catch(() => null) : null;
      // A superseded job stops here rather than work the cover out again.
      job.signal.throwIfAborted();
      built.cover = early ?? await coverOfToolpathParallel(built.toolpath, built.sliced.layerHeightMm, job.signal, undefined, built.shown ?? undefined);
      built.toolpath = null; // before the sweep, which allocates a whole mesh again
      built.shown = null;
      await job.checkpoint();
    }
    const cover = built.cover;
    built.hidden = cover ? (built.faces ? hiddenFaces(built.faces, cover) : sweep({ ...built.centreline, cover }).hidden ?? null) : null;
    built.cover = undefined;
    built.faces = undefined;
    return built.hidden;
  }

  /** The lite mesh sweeps the cached centreline: no parse, no slice. */
  async lite(job: Job): Promise<BeadMesh> {
    const built = this.built;
    if (!built) throw new Error("no print is loaded");
    await job.checkpoint();
    return sweep(thin(built.centreline), true);
  }

  private async mesh(src: PrintSource, settings: SliceSettings, job: Job): Promise<Opened> {
    const key = keyOf(src, settings);
    let built = this.built?.key === key ? this.built : null;
    if (!built) {
      built = await this.build(src, settings, key, job);
      // A superseded open must not leave its print where the newer one's lite mesh and faces read.
      job.signal.throwIfAborted();
      this.built = built;
    }
    job.stage("sweeping");
    await job.checkpoint();
    // The hidden faces need only the toolpath: their cover test runs on its own workers while this thread sweeps.
    // Where it would run on this thread instead, it waits for hidden(), after the part is shown.
    if (built.toolpath && built.cover === undefined && built.coverWork === undefined) {
      built.coverWork = coverOfToolpathOnWorkers(built.toolpath, built.sliced.layerHeightMm, job.signal, built.shown ?? undefined) ?? undefined;
      built.coverWork?.catch(() => {});
    }
    // Hidden faces to come: the sweep notes where each triangle came from, so marking them needs no second sweep.
    if (built.toolpath && built.hidden === undefined) {
      const { mesh, faces } = sweepWithFaces(built.centreline);
      built.faces = faces;
      return { sliced: built.sliced, mesh };
    }
    return { sliced: built.sliced, mesh: sweep(built.centreline) };
  }

  private async build(src: PrintSource, settings: SliceSettings, key: string, job: Job): Promise<Built> {
    job.stage("reading");
    if (src.kind === "bin") {
      const res = await fetch(src.url, { signal: job.signal });
      if (!res.ok) throw new Error(`${src.url}: HTTP ${res.status}`);
      const bin = fromBin(await res.arrayBuffer());
      const sliced: SlicedPrint = {
        settings: DEFAULT_SLICE, settingsSource: "file", layerHeightMm: bin.centreline.h,
        layerTimeS: bin.layerTime, layerFan: bin.layerFan, filamentName: null, bedFromFile: null,
        note: "prebuilt centreline: its slicing settings are not recorded",
      };
      return { key, sliced, centreline: bin.centreline, toolpath: null };
    }
    const bytes = await this.bytes;
    if (!bytes) throw new Error("the file could not be read");
    await job.checkpoint();

    let text: string, note: string | null = null, palette: FilamentSlot[] | undefined;
    let sliced: Omit<SlicedPrint, "layerTimeS" | "layerFan">;
    if (src.kind === "stl") {
      job.stage("slicing");
      ({ text, palette } = await sliceModel(bytes, settings, job.signal));
      sliced = { settings, settingsSource: "booth", layerHeightMm: settings.layerHeight, filamentName: null, bedFromFile: null, note };
    } else {
      if (isZip(bytes)) ({ text, note, palette } = await gcodeFrom3mf(bytes));
      else text = isBgcode(bytes) ? await gcodeFromBgcode(bytes) : new TextDecoder().decode(bytes);
      const header = readHeader(text);
      if (header.unmodelled.length) note = [note, `file also sets ${header.unmodelled.join(", ")}`].filter(Boolean).join("; ");
      sliced = {
        settings: header.settings, settingsSource: "file", layerHeightMm: header.settings.layerHeight,
        filamentName: header.filamentName, bedFromFile: header.bed, note,
      };
    }
    job.stage("parsing");
    await job.checkpoint();
    const tp = parse(text, sliced.layerHeightMm);
    if (src.kind === "gcode") evenLayers(tp, sliced.layerHeightMm);
    job.stage("walls");
    await job.checkpoint();
    const shown = shownRuns(tp);
    const centreline = wallsToCentreline(tp, sliced.layerHeightMm, undefined, shown);
    if (centreline.tools.length > 1) sliced.palette = readPalette(src.kind === "gcode" ? text : undefined, centreline.tools, palette);
    return { key, sliced: { ...sliced, ...tablesOf(tp) }, centreline, toolpath: tp, shown };
  }
}
