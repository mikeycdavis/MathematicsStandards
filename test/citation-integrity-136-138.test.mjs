// Regressions for #136 (option A), #138 and the framework-subject integrity self-check.
// Fixtures are copied to the OS temp dir first: validate inside the repo would pick up the ancestor project-policy.yml.
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(process.env.MS_ROOT ?? ".");
const CLI = join(ROOT, "scripts/standards.mjs");
function validate(fixture, edit) {
  const dir = mkdtempSync(join(tmpdir(), "ms-draft-"));
  cpSync(join(ROOT, "test/fixtures", fixture), dir, { recursive: true });
  if (edit) edit(dir);
  const p = spawnSync(process.execPath, [CLI, "validate", dir, "--json"], { encoding: "utf8" });
  return { code: p.status, json: JSON.parse(p.stdout) };
}
const ruleOf = (j, id) => j.results.find((r) => r.ruleId === id);
const ledger = (dir) => join(dir, "artifacts/claims-ledger.md");

// --- #136 C1/C2. RED today: status COMPLIANT, score 100, surface resolved-nonempty. -------------
// Written for option A (Mike-approved 2026-12-23: the surface and the verdict must reflect an absent anchor). If the owner
// picks option B (the warning is sufficient) replace the two assertions on `surface` with a test
// that pins the current warning and the COMPLIANT verdict, and record the decision in the CHANGELOG.
test("#136 an anchor that does not exist is not reported as resolved by the inspected surface", () => {
  const { json } = validate("locator-anchor-absent");
  assert.equal(ruleOf(json, "evidence.locator-fragment-resolves").status, "failed"); // option A: required/error
  const surf = ruleOf(json, "evidence.artifact-linked").inspected.surfaces.find((s) => s.surface === "cited-artifacts");
  assert.ok(surf.reason && /not found/.test(surf.reason), "cited-artifacts must say a declared locator was not found");
  assert.deepEqual(surf.paths.filter((i) => i.includes("#")), [], "items stay bare files (design D7)");
});
// Controls: a valid anchor, a duplicate-heading anchor, a missing file and a bare file still behave.
test("#136 control: resolvable anchor stays COMPLIANT with no surface reason", () => {
  const { json, code } = validate("locator-anchor-present");
  assert.equal(code, 0);
  assert.equal(json.status, "COMPLIANT");
  const surf = ruleOf(json, "evidence.artifact-linked").inspected.surfaces.find((s) => s.surface === "cited-artifacts");
  assert.ok(!surf.reason);
});
test("#136 control: anchor plus missing file still fails artifact-linked (D3)", () => {
  const { json } = validate("locator-anchor-and-missing-file");
  assert.equal(ruleOf(json, "evidence.artifact-linked").status, "failed");
});
test("#136 control: a failing anchor exits non-zero", () => {
  assert.notEqual(validate("locator-anchor-absent").code, 0);
});
test("#136 envelope schemaVersion stays 2.0", () => {
  assert.equal(validate("locator-anchor-absent").json.schemaVersion, "2.0");
});
test("#136 a missing anchor changes the overall verdict (option A only)", () => {
  const { json } = validate("locator-anchor-absent");
  assert.notEqual(json.status, "COMPLIANT");
});

// --- DOI arm of literature.resolvable-identifiers is unreachable. RED today. --------------------
// detectLiterature extracts /\b(10\.\d{4,9}\/\S+)/ and then tests it with /^10\.\d{4,9}\/\S+$/, so the
// test can never fail. A DOI whose prefix has too few digits is never extracted, so never flagged.
for (const bad of ["doi 10.12/x", "doi:10.1234.abc", "DOI 10.12345"]) {
  test(`malformed DOI is reported: ${bad}`, () => {
    const { json } = validate("locator-anchor-present", (d) => {
      const t = readFileSync(ledger(d), "utf8").replace("Oxford, 1979.", `Oxford, 1979. ${bad}`);
      writeFileSync(ledger(d), t);
    });
    assert.notEqual(ruleOf(json, "literature.resolvable-identifiers").status, "passed");
  });
}
// Control, green today: the arXiv arm does fire.
test("malformed arXiv identifier is reported (control)", () => {
  const { json } = validate("locator-anchor-present", (d) => {
    writeFileSync(ledger(d), readFileSync(ledger(d), "utf8").replace("Oxford, 1979.", "Oxford, 1979. arXiv:12345"));
  });
  assert.equal(ruleOf(json, "literature.resolvable-identifiers").status, "warning");
});

// --- #138 negative controls: well-formed identifiers and prose numbers stay quiet. ---------------
for (const good of ["doi:10.1000/xyz123", "https://doi.org/10.1038/nature12373.", "DOI 10.1007/978-3-540-77974-2, pp. 10.5"]) {
  test(`well-formed DOI is not flagged: ${good}`, () => {
    const { json } = validate("locator-anchor-present", (d) => {
      writeFileSync(ledger(d), readFileSync(ledger(d), "utf8").replace("Oxford, 1979.", `Oxford, 1979. ${good}`));
    });
    assert.equal(ruleOf(json, "literature.resolvable-identifiers").status, "passed");
  });
}
test("prose decimal 'p. 10.5' is not read as a DOI", () => {
  const { json } = validate("locator-anchor-present", (d) => {
    writeFileSync(ledger(d), readFileSync(ledger(d), "utf8").replace("Oxford, 1979.", "Oxford, 1979, p. 10.5."));
  });
  assert.equal(ruleOf(json, "literature.resolvable-identifiers").status, "passed");
});

// --- validate on a framework-integrity failure. Run against a COPY of the pack in OS temp. -------
import { cpSync as cp, rmSync } from "node:fs";
function packCopy() {
  const dir = mkdtempSync(join(tmpdir(), "ms-pack-"));
  cp(ROOT, dir, { recursive: true, filter: (s) => !/[\\/](\.git|node_modules)([\\/]|$)/.test(s) });
  return dir;
}
const tamper = (pack) => {
  const f = join(pack, "artifacts/provenance-digests.json");
  writeFileSync(f, readFileSync(f, "utf8").replace(/[0-9a-f]{64}/, "0".repeat(64)));
};
const run = (pack, target, ...a) => {
  const p = spawnSync(process.execPath, [join(pack, "scripts/standards.mjs"), "validate", target, "--json", ...a], { encoding: "utf8" });
  return { code: p.status, json: JSON.parse(p.stdout) };
};
test("self-validation: untampered pack is COMPLIANT, exit 0 (control)", () => {
  const pack = packCopy();
  const r = run(pack, pack);
  assert.equal(r.code, 0);
  assert.equal(r.json.status, "COMPLIANT");
});
test("self-validation: a failed integrity rule makes the pack NON_COMPLIANT, exit 1", () => {
  const pack = packCopy();
  tamper(pack);
  const r = run(pack, pack);
  assert.equal(r.json.status, "NON_COMPLIANT");
  assert.notEqual(r.code, 0);
  assert.ok(r.json.foreignFailures.some((f) => f.rule === "integrity.provenance-digest"), "still named");
});
test("adopter run is unchanged when the pack's own integrity fails (control)", () => {
  const pack = packCopy();
  tamper(pack);
  const dir = mkdtempSync(join(tmpdir(), "ms-adopter-"));
  cpSync(join(ROOT, "test/fixtures/locator-anchor-present"), dir, { recursive: true });
  const r = run(pack, dir);
  assert.equal(r.json.status, "COMPLIANT");
  assert.equal(r.code, 0);
  assert.ok(r.json.foreignFailures.some((f) => f.rule === "integrity.provenance-digest"));
});

// --- review findings: anchors GitHub would resolve must not fail now that the rule is required. ---
function withProof(body, locator) {
  return validate("locator-anchor-present", (d) => {
    const proof = join(d, "proofs/clm-0002.md");
    writeFileSync(proof, body);
    const t = readFileSync(ledger(d), "utf8").replace(/proofs\/clm-0002\.md#[^\s`,;)]+/g, `proofs/clm-0002.md#${locator}`);
    writeFileSync(ledger(d), t);
  }).json;
}
const fragRule = (j) => ruleOf(j, "evidence.locator-fragment-resolves").status;
test("accented heading resolves", () => assert.equal(fragRule(withProof("# Résumé of CLM-0002\n\ntext\n", "résumé-of-clm-0002")), "passed"));
test("percent-encoded accented anchor resolves", () => assert.equal(fragRule(withProof("# Résumé of CLM-0002\n", "r%C3%A9sum%C3%A9-of-clm-0002")), "passed"));
test("setext heading resolves", () => assert.equal(fragRule(withProof("Setext Head\n===========\n\ntext\n", "setext-head")), "passed"));
test("heading containing a link resolves", () => assert.equal(fragRule(withProof("## [link](http://x.y) z\n", "link-z")), "passed"));
test("duplicate headings resolve with -1 suffix", () => assert.equal(fragRule(withProof("## Base\n\n## Base\n", "base-1")), "passed"));
test("line anchor is not a project failure", () => assert.notEqual(fragRule(withProof("one\ntwo\nthree\n", "L1-L3")), "failed"));
test("a genuinely absent anchor still fails", () => assert.equal(fragRule(withProof("## Base\n", "nope")), "failed"));
test("every DOI in a citation is checked", () => {
  const { json } = validate("locator-anchor-present", (d) => {
    writeFileSync(ledger(d), readFileSync(ledger(d), "utf8").replace("Oxford, 1979.", "Oxford, 1979. doi:10.1000/ok; doi:10.12/bad"));
  });
  assert.notEqual(ruleOf(json, "literature.resolvable-identifiers").status, "passed");
});
test("closing punctuation does not make a good DOI malformed", () => {
  const { json } = validate("locator-anchor-present", (d) => {
    writeFileSync(ledger(d), readFileSync(ledger(d), "utf8").replace("Oxford, 1979.", 'Oxford, 1979. <https://doi.org/10.1000/abc> "doi:10.1000/xyz"'));
  });
  assert.equal(ruleOf(json, "literature.resolvable-identifiers").status, "passed");
});
test("duplicate headings colliding with a literal suffix resolve like GitHub (base, base-1, base-1-1)", () => {
  const body = "## Base\n\n## Base\n\n## Base-1\n";
  for (const a of ["base", "base-1", "base-1-1"]) assert.equal(fragRule(withProof(body, a)), "passed", a);
});
test("multiline setext heading resolves as the whole paragraph", () => {
  assert.equal(fragRule(withProof("Alpha\nBeta\n====\n", "alpha-beta")), "passed");
  assert.equal(fragRule(withProof("Alpha\nBeta\n====\n", "beta")), "failed");
});
test("inline HTML and common entities in a heading resolve", () => {
  assert.equal(fragRule(withProof("## A <em>B</em>\n", "a-b")), "passed");
  assert.equal(fragRule(withProof("## A &amp; B\n", "a--b")), "passed");
});
test("an uncomputable entity heading makes a missing anchor a framework limitation, not a failure", () => {
  assert.notEqual(fragRule(withProof("## A &copy; B\n", "whatever")), "failed");
});
test("rendered-text slugs: code with HTML token, underscore emphasis, reference link, quote/list heading, consecutive setext", () => {
  assert.equal(fragRule(withProof("## Using `<div>` tags\n", "using-div-tags")), "passed");
  assert.equal(fragRule(withProof("## `Vec<T>` basics\n", "vect-basics")), "passed");
  assert.equal(fragRule(withProof("## The _emph_ word\n", "the-emph-word")), "passed");
  assert.equal(fragRule(withProof("## snake_case name\n", "snake_case-name")), "passed");
  assert.equal(fragRule(withProof("## [Ref][r]\n\n[r]: http://x\n", "ref")), "passed");
  assert.equal(fragRule(withProof("> ## Quoted\n", "quoted")), "passed");
  assert.equal(fragRule(withProof("First\n---\nSecond\n---\n", "second")), "passed");
  assert.equal(fragRule(withProof("First\n---\nSecond\n---\n", "first")), "passed");
});
test("common entities do not make the document uncertain; thematic breaks are not headings", () => {
  assert.equal(fragRule(withProof("## A &amp; B\n", "nope")), "failed");
  assert.equal(fragRule(withProof("---\n---\n\n## Real\n", "---")), "failed");
  assert.equal(fragRule(withProof("---\n---\n\n## Real\n", "real")), "passed");
});
test("autolink heading text is kept in the slug", () => {
  assert.equal(fragRule(withProof("## <https://example.com>\n", "httpsexamplecom")), "passed");
});
test("escaped underscores stay literal and image alt text is dropped", () => {
  assert.equal(fragRule(withProof("## Foo\\_bar\n", "foo_bar")), "passed");
  assert.equal(fragRule(withProof("## ![img](a.png) Title\n", "-title")), "passed");
});
test("link destinations with balanced parentheses render as their text", () => {
  assert.equal(fragRule(withProof("## [Proof](http://x/a_(b)) details\n", "proof-details")), "passed");
});
test("unmatched underscores, numbered-list headings, front matter, nested fences, reference images", () => {
  assert.equal(fragRule(withProof("## _config\n", "_config")), "passed");
  assert.equal(fragRule(withProof("## foo_ bar\n", "foo_-bar")), "passed");
  assert.equal(fragRule(withProof("## The _emph_ word\n", "the-emph-word")), "passed");
  assert.equal(fragRule(withProof("1. # Foo\n", "foo")), "passed");
  assert.equal(fragRule(withProof("---\ntitle: T\n---\n\n## Real\n", "title-t")), "failed");
  assert.equal(fragRule(withProof("````\n```\n# In\n````\n\n## Out\n", "in")), "failed");
  assert.equal(fragRule(withProof("## ![i][r] Title\n\n[r]: a.png\n", "-title")), "passed");
});
test("undefined reference links are a framework limitation; fences inside containers are tracked", () => {
  assert.notEqual(fragRule(withProof("## [Proof][unknown]\n", "whatever")), "failed");
  assert.equal(fragRule(withProof("> ```\n> # In\n> ```\n\n## Out\n", "in")), "failed");
  assert.equal(fragRule(withProof("- ```\n  # In\n  ```\n\n## Out\n", "out")), "passed");
});
test("a fence left open at the end of a document is a framework limitation", () => {
  assert.notEqual(fragRule(withProof("```\ncode\n\n## Real\n", "real-x")), "failed");
});
test("HTML comments in a heading are dropped", () => {
  assert.equal(fragRule(withProof("## A <!-- note --> B\n", "a--b")), "passed");
});
test("email autolink text is kept in the slug", () => {
  assert.equal(fragRule(withProof("## Contact <alice@example.com>\n", "contact-aliceexamplecom")), "passed");
});
test("an opening thematic break is not front matter", () => {
  assert.equal(fragRule(withProof("---\n\n## Proof\n\ntext\n\n---\n", "proof")), "passed");
});
test("blockquoted setext is a framework limitation; reference definitions end a setext paragraph", () => {
  assert.notEqual(fragRule(withProof("> Proof\n> =====\n", "nope")), "failed");
  assert.equal(fragRule(withProof("[r]: http://x\nTitle\n=====\n", "title")), "passed");
});
test("inline triple-backtick spans and indented code do not open fences", () => {
  assert.equal(fragRule(withProof("```x``` text\n\n## Before\n\n```js\ncode\n```\n\n## After\n", "before")), "passed");
  assert.equal(fragRule(withProof("para\n\n    ```\n    code\n\n## Before\n\n```js\nc\n```\n\n## After\n", "before")), "passed");
});
test("shortcut-reference images and list-contained setext", () => {
  assert.equal(fragRule(withProof("## ![logo] Title\n\n[logo]: logo.png\n", "-title")), "passed");
  assert.notEqual(fragRule(withProof("- Proof\n  =====\n", "nope")), "failed");
});
test("commented-out headings issue no anchors; a quote ends its fence", () => {
  assert.equal(fragRule(withProof("## Proof\n\n<!--\n## Proof\n-->\n", "proof-1")), "failed");
  assert.equal(fragRule(withProof("> ```\n> x\n\n## Real\n\n```\ny\n```\n", "real")), "passed");
});
test("a list item ends its fence", () => {
  assert.equal(fragRule(withProof("- ```\n  code\n\n## Real\n\n```\ny\n```\n", "real")), "passed");
});
test("a comment opener inside a code span is not a comment", () => {
  assert.equal(fragRule(withProof("## The `<!--` token\n\n## After\n", "after")), "passed");
});
test("code span padding is trimmed; a mid-line comment opener is not a comment block", () => {
  assert.equal(fragRule(withProof("# ` a `\n", "a")), "passed");
  assert.equal(fragRule(withProof("text <!-- a\n# Two\n-->\n", "two")), "passed");
});
test("an indented ATX line is a framework limitation, not an absent anchor", () => {
  assert.notEqual(fragRule(withProof("- item\n\n    ## Proof\n", "nope")), "failed");
});
test("a setext paragraph touching a raw HTML block is a framework limitation", () => {
  assert.notEqual(fragRule(withProof("<div>\nTitle\n=====\n</div>\n", "nope")), "failed");
  assert.notEqual(fragRule(withProof("<details>\nProof\n---\n", "nope")), "failed");
});
