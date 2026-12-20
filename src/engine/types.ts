// 256 bypasses the client color transform. Explicit 255 is not an identity.
export type Chroma = 0 | 255 | 256;

export interface BnrRec {
  ev: string;
  [k: string]: unknown;
}
