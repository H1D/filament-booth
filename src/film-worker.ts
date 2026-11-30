/**
 * film-worker.ts: tone maps a band of rows for film-parallel.ts. Every array
 * in the request lives in shared memory, so nothing is copied either way.
 */
import { toneMapRows, type AgxData, type RadianceFrame, type ToneMapPrep } from "./film";
import type { FilmOptics } from "./document";

export interface ToneMapBand {
  readonly id: number;
  readonly frame: RadianceFrame;
  readonly lut: AgxData;
  readonly optics: FilmOptics;
  readonly prep: ToneMapPrep;
  readonly y0: number;
  readonly y1: number;
  readonly out: Uint8ClampedArray;
}

export type ToneMapReply = { readonly id: number } | { readonly id: number; readonly error: string };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ToneMapBand>) => void) | null;
  postMessage: (message: ToneMapReply) => void;
};

scope.onmessage = (event) => {
  const band = event.data;
  try {
    toneMapRows(band.frame, band.lut, band.optics, band.prep, band.y0, band.y1, band.out);
    scope.postMessage({ id: band.id });
  } catch (error) {
    scope.postMessage({ id: band.id, error: error instanceof Error ? error.message : String(error) });
  }
};
