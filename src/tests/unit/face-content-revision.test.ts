/** @vitest-environment node */
import { call } from "@orpc/server";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  faceIdentities,
  faceIdentityMembers,
  faceVectors,
  photos,
} from "@/db/schema";

const state = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/db", () => ({ getDatabase: () => state.db }));

import {
  getFaceIdentity,
  listPhotoFaces,
  reviewFace,
} from "@/ipc/faces/handlers";
import {
  getCurrentFaceIdentityCentroid,
  persistFacePhoto,
  reclusterAllFaces,
} from "@/services/face-detector";

let sqlite: Database.Database;
let db: ReturnType<typeof drizzle>;
beforeEach(() => {
  sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  db = drizzle(sqlite);
  migrate(db, { migrationsFolder: "drizzle" });
  state.db = db;
  db.insert(photos)
    .values({ id: 1, path: "/photo.jpg", filename: "photo.jpg" })
    .run();
  db.insert(faceVectors)
    .values({
      id: 1,
      photoId: 1,
      faceIndex: 0,
      contentRevision: 0,
      bboxX: 0,
      bboxY: 0,
      bboxWidth: 1,
      bboxHeight: 1,
      embedding: JSON.stringify([1, 0]),
    })
    .run();
  db.insert(faceIdentities)
    .values({
      id: 1,
      name: "person",
      isConfirmed: true,
      centroidEmbedding: JSON.stringify([1, 0]),
    })
    .run();
  db.insert(faceIdentityMembers)
    .values({ identityId: 1, faceVectorId: 1 })
    .run();
});
afterEach(() => sqlite.close());

it("keeps confirmed history while excluding it from current faces and centroids", async () => {
  expect(getCurrentFaceIdentityCentroid(1)).toEqual([1, 0]);
  db.update(photos).set({ contentRevision: 1 }).where(eq(photos.id, 1)).run();
  expect(getCurrentFaceIdentityCentroid(1)).toBeNull();
  expect(await call(listPhotoFaces, { photoId: 1 })).toEqual([]);
  expect(await call(getFaceIdentity, { id: 1 })).toMatchObject({
    staleFaceCount: 1,
    faces: [],
  });
  expect(db.select().from(faceIdentityMembers).all()).toHaveLength(1);
});

it("rejects review mutations for an obsolete detected face", async () => {
  db.update(photos).set({ contentRevision: 1 }).where(eq(photos.id, 1)).run();
  await expect(
    call(reviewFace, { faceVectorId: 1, action: "reject" })
  ).rejects.toThrow();
  expect(db.select().from(faceVectors).get()?.isRejected).toBe(false);
});

it("updates a same-content confirmed face without duplicating or detaching its identity", () => {
  db.update(photos)
    .set({ analysisGeneration: 1, isFaceProcessed: false })
    .run();
  db.transaction(() =>
    persistFacePhoto(
      db,
      {
        id: 1,
        faces: [
          {
            faceIndex: 0,
            bbox: { x: 0.2, y: 0.3, width: 0.4, height: 0.5 },
            confidence: 0.99,
            embedding: [0.8, 0.2],
          },
        ],
      },
      0
    )
  );
  expect(db.select().from(faceVectors).all()).toHaveLength(1);
  expect(db.select().from(faceVectors).get()).toMatchObject({
    id: 1,
    contentRevision: 0,
    bboxX: 0.2,
    bboxY: 0.3,
    embedding: "[0.8,0.2]",
  });
  expect(db.select().from(faceIdentityMembers).get()).toMatchObject({
    identityId: 1,
    faceVectorId: 1,
  });
});

it("keeps an earlier confirmed face as history when detection belongs to new content", () => {
  db.update(photos).set({ contentRevision: 1 }).run();
  db.transaction(() =>
    persistFacePhoto(
      db,
      {
        id: 1,
        faces: [
          {
            faceIndex: 0,
            bbox: { x: 0.2, y: 0.3, width: 0.4, height: 0.5 },
            confidence: 0.99,
            embedding: [0.8, 0.2],
          },
        ],
      },
      1
    )
  );
  expect(db.select().from(faceVectors).all()).toHaveLength(2);
  expect(db.select().from(faceIdentityMembers).get()).toMatchObject({
    identityId: 1,
    faceVectorId: 1,
  });
});

it.each([
  null,
  3,
])("preserves excluded GIF assignments without using them as a centroid (%s frames)", async (animationFrameCount) => {
  db.update(photos).set({ format: "gif", animationFrameCount }).run();
  db.update(faceIdentities)
    .set({ isConfirmed: false, representativePhotoId: 1 })
    .run();
  expect(getCurrentFaceIdentityCentroid(1)).toBeNull();
  reclusterAllFaces();
  expect(await call(getFaceIdentity, { id: 1 })).toMatchObject({
    name: "person",
    representativePhotoId: 1,
    faces: [{ photoId: 1, identitySimilarity: null }],
  });
  expect(db.select().from(faceIdentityMembers).all()).toHaveLength(1);
  db.update(photos).set({ animationFrameCount: 1 }).run();
  expect(getCurrentFaceIdentityCentroid(1)).toEqual([1, 0]);
});
