// The warm's plan moved out of
// http.server.ts into warm-plan.ts, which stays pure, and TrackingRequest moved
// to types.ts, so reads.ts no longer imports http.server.ts (the old cycle).

/// <reference types="vitest/globals" />
/* global describe, it, expect */
import { readFileSync } from "node:fs";
import * as path from "node:path";

const API = path.resolve(__dirname, "../lib/tracking/api");
const source = (name: string) => readFileSync(path.join(API, name), "utf8");

/** Every module path the file names: import, export ... from, import() and require(). */
function imported(text: string): string[] {
  const found = [
    ...text.matchAll(/\b(?:import|export)\b[^"'`;]*?\bfrom\s*["'`]([^"'`]+)["'`]/g),
    ...text.matchAll(/\bimport\s*["'`]([^"'`]+)["'`]/g),
    ...text.matchAll(/\b(?:import|require)\s*\(\s*["'`]([^"'`]+)["'`]/g),
  ];
  return found.map((m) => m[1]);
}

const SUPABASE_CLIENT = /@supabase\/|integrations\/supabase|client\.server/;

describe("warm-plan.ts is pure", () => {
  const text = source("warm-plan.ts");

  it("imports no supabase client", () => {
    expect(imported(text).filter((m) => SUPABASE_CLIENT.test(m))).toEqual([]);
  });

  it("reads no process.env or import.meta.env", () => {
    expect(text).not.toMatch(/\bprocess\s*\.\s*env\b|\bprocess\s*\[|\bimport\s*\.\s*meta\b/);
  });

  it("imports no @vercel/functions", () => {
    expect(imported(text).filter((m) => m.startsWith("@vercel/"))).toEqual([]);
  });

  it("imports only the pure helpers it was written against, and no server module", () => {
    expect(imported(text).sort()).toEqual(
      ["../video-pane", "./reads", "./response-cache", "./scope"].sort(),
    );
    expect(imported(text).filter((m) => /\.server\b/.test(m))).toEqual([]);
  });

  it("holds no module state", () => {
    expect(text).not.toMatch(/^\s*(?:export\s+)?(?:let|var)\s/m);
    // A top-level const may hold a literal or a function, never a container built at load.
    expect(text).not.toMatch(/^(?:export\s+)?const\s+\w+[^=\n]*=\s*new\s/m);
  });

  it("the import scan catches every form", () => {
    expect(imported(`import { a } from "@supabase/supabase-js";`)).toEqual([
      "@supabase/supabase-js",
    ]);
    expect(
      imported(`import type {\n  X,\n} from "@/integrations/supabase/client.server";`),
    ).toEqual(["@/integrations/supabase/client.server"]);
    expect(imported(`export * from '@vercel/functions';`)).toEqual(["@vercel/functions"]);
    expect(imported(`import "./http.server";`)).toEqual(["./http.server"]);
    expect(imported(`const m = await import("./http.server");`)).toEqual(["./http.server"]);
  });
});

describe("reads.ts and http.server.ts no longer import each other", () => {
  it("reads.ts imports nothing from http.server.ts", () => {
    expect(imported(source("reads.ts")).filter((m) => /http\.server/.test(m))).toEqual([]);
  });

  it("reads.ts takes TrackingRequest from types.ts", () => {
    expect(source("reads.ts")).toMatch(/import type \{ TrackingRequest \} from "\.\/types";/);
    expect(source("types.ts")).toMatch(/export interface TrackingRequest\b/);
  });
});

describe("http.server.ts keeps only the request edge", () => {
  const text = source("http.server.ts");

  it("re-exports nothing it no longer owns", () => {
    expect(text.match(/^export\s*(type\s*)?\{/m)).toBeNull();
    expect(text.match(/^export\b[^;]*\bfrom\s*["']/m)).toBeNull();
  });

  it("exports exactly the edge handlers", () => {
    const names = [...text.matchAll(/^export\s+(?:async\s+)?function\s+(\w+)/gm)].map((m) => m[1]);
    expect(names.sort()).toEqual([
      "buildHandler",
      "freshnessHandler",
      "sharedReadHandler",
      "trackingWriteHandler",
    ]);
  });
});
