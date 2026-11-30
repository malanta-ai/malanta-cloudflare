import { test } from "node:test";
import assert from "node:assert/strict";
import { candidateNames } from "../src/names.js";

test("candidateNames: the host and every parent domain; IP literals as is", () => {
  assert.deepEqual(candidateNames("a.b.example.com"), ["a.b.example.com", "b.example.com", "example.com", "com"]);
  assert.deepEqual(candidateNames("x.y.github.io"), ["x.y.github.io", "y.github.io", "github.io", "io"]);
  assert.deepEqual(candidateNames("Example.COM."), ["example.com", "com"]);
  assert.deepEqual(candidateNames("192.0.2.7"), ["192.0.2.7"]);
});
