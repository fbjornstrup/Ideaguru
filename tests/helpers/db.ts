import { connectLocal, type Db } from "@/db/client";

/** A fresh, empty, in-memory database with the real schema applied. */
export function createTestDb(): Promise<Db> {
  return connectLocal(undefined);
}

export function fakeEmbedding(seed: number, dimensions = 1536): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  vector[seed % dimensions] = 1;
  return vector;
}
