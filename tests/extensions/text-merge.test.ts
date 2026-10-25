import test from "node:test";
import assert from "node:assert/strict";
import { mergeText } from "../../resources/extension-runtime/text-merge.ts";

test("original text merges disjoint edits without changing line endings or final newlines",()=>{
  assert.equal(mergeText("a\nb\nc\n","A\nb\nc\n","a\nb\nC\n"),"A\nb\nC\n");
  assert.equal(mergeText("a\r\nb\r\nc\r\n","A\r\nb\r\nc\r\n","a\r\nb\r\nC\r\n"),"A\r\nb\r\nC\r\n");
  assert.equal(mergeText("a\nb\nc","a\nnew\nb\nc","a\nb\nC"),"a\nnew\nb\nC");
  assert.equal(mergeText("a\nb\nc\nd","a\nc\nd","a\nb\nc\nD"),"a\nc\nD");
});
test("overlapping edits and competing insertions preserve a conflict",()=>{
  assert.equal(mergeText("a\nb","a\nB","a\nother"),undefined);
  assert.equal(mergeText("a\nb","a\nleft\nb","a\nright\nb"),undefined);
  assert.equal(mergeText("a","a","b"),"b");
  assert.equal(mergeText("a","b","b"),"b");
});
