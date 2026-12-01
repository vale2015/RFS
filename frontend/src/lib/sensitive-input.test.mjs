import assert from "node:assert/strict";
import test from "node:test";
import { detectSensitiveInput, SENSITIVE_INPUT_REPLY } from "./sensitive-input.mjs";

const now = new Date("2026-11-30T12:00:00Z");
const draft = { staffDraft: true, now };
const open = { staffDraft: false, now };

test("passport patterns apply at all times", () => {
  for (const text of ["TEST12345", "my passport is AB1234567", "passport: 123456789", "ID 98765432", "document number K1234567", "test98765"]) {
    assert.equal(detectSensitiveInput(text, open), true, text);
  }
});

test("passport pattern needs digits and either a keyword or the whole message", () => {
  for (const text of ["find staff Sam", "rota for next week", "table for four people", "the passports are ready", "book 2026-12-05", "reference ABCDEFGH"]) {
    assert.equal(detectSensitiveInput(text, open), false, text);
  }
  assert.equal(detectSensitiveInput("reserve table 1234567 tonight", open), false);
  assert.equal(detectSensitiveInput("passport 1234", open), false);
});

test("National Insurance numbers are blocked and look-alikes are not", () => {
  for (const text of ["AB123456C", "ab 12 34 56 c", "my NI is JG 10 20 30 D"]) assert.equal(detectSensitiveInput(text, open), true, text);
  // Invalid prefixes or suffixes are not National Insurance numbers (a bare 6-digit token still trips the passport rule).
  for (const text of ["DQ 12 34 56 C", "AB 12 34 56 E", "AB 12 34 5"]) assert.equal(detectSensitiveInput(text, open), false, text);
});

test("dates of birth apply only with the draft flag and only when at least 16 years old", () => {
  for (const text of ["12/04/1990", "12-04-1990", "12.04.1990", "1990-04-12", "12 April 1990", "3rd Mar 1985", "12 apr 1990"]) {
    assert.equal(detectSensitiveInput(text, draft), true, text);
    assert.equal(detectSensitiveInput(text, open), false, text);
  }
  for (const text of ["book a table for 4 on 2026-12-05", "report for 01/11/2026", "bookings on 5 December 2026", "30/02/1990", "12/04/2015"]) {
    assert.equal(detectSensitiveInput(text, draft), false, text);
  }
  assert.equal(detectSensitiveInput("30/11/2010", draft), true);
  assert.equal(detectSensitiveInput("30/12/2010", draft), false);
});

test("UK postcodes apply only with the draft flag", () => {
  for (const text of ["SW1A 1AA", "sw1a1aa", "E1 6AN", "M1 1AE", "she is at EC1A 1BB today"]) {
    assert.equal(detectSensitiveInput(text, draft), true, text);
    assert.equal(detectSensitiveInput(text, open), false, text);
  }
  for (const text of ["table 4 B2", "find staff Sam", "B2 7"]) assert.equal(detectSensitiveInput(text, draft), false, text);
});

test("Unicode and zero-width evasion is normalised away", () => {
  assert.equal(detectSensitiveInput("ＴＥＳＴ１２３４５", open), true);
  assert.equal(detectSensitiveInput("TEST​12345", open), true);
  assert.equal(detectSensitiveInput("TE­ST12‍345", open), true);
  assert.equal(detectSensitiveInput("12​/04/1990", draft), true);
  assert.equal(detectSensitiveInput("１２／０４／１９９０", draft), true);
});

test("empty and non-string input is never blocked and the reply is fixed", () => {
  assert.equal(detectSensitiveInput("", draft), false);
  assert.equal(detectSensitiveInput(null, draft), false);
  assert.equal(detectSensitiveInput(undefined, open), false);
  assert.match(SENSITIVE_INPUT_REPLY, /secure staff fields/);
});

test("US, two-digit-year, ordinal and month-first dates of birth are caught", () => {
  for (const text of ["03/25/1990", "01/02/90", "1st of February 1990", "February 1, 1990", "Feb 1st 1990", "1990/02/01", "1-Feb-1990", "1 Feb 90", "1.Feb.90"]) {
    assert.equal(detectSensitiveInput(text, draft), true, text);
    assert.equal(detectSensitiveInput(text, open), false, text);
    assert.equal(detectSensitiveInput(`born ${text}`, open), true, text);
  }
  for (const text of ["report for 2012-05-01", "report for 01/11/26", "report for 2026-12-05 to 2026-12-12"]) assert.equal(detectSensitiveInput(text, draft), false, text);
});

test("postcodes tolerate any whitespace", () => {
  for (const text of ["SW1A  1AA", "SW1A	1AA", "SW1A 1AA", "SW1A1AA"]) assert.equal(detectSensitiveInput(text, draft), true, text);
});

test("spaced, hyphenated and fullwidth passports are caught", () => {
  for (const text of ["his passport is 1234 5678 9", "passport: 12-34-56-78-9", "passport １２３４５６７８９", "1234 5678 9"]) {
    assert.equal(detectSensitiveInput(text, open), true, text);
  }
});

test("invisible characters and look-alike letters are folded before matching", () => {
  for (const text of ["pass​port 12​3456789", "AB12͏3456C", "АВ123456С", "A B 1 2 3 4 5 6 C", "ni ΑΒ 12 34 56 C"]) {
    assert.equal(detectSensitiveInput(text, open), true, text);
  }
  assert.equal(detectSensitiveInput("SW1A͏ 1AA", draft), true);
});

test("a number introduced as a report reference is allowed, a passport is still blocked", () => {
  for (const text of ["show report id 123456", "download report id 1234567 as pdf", "show report 123456", "open saved report #123456", "123456", "report 20261201"]) {
    assert.equal(detectSensitiveInput(text, open), false, text);
  }
  for (const text of ["passport report 123456789", "passport 123456789 for report id 5", "id 123456789", "1234567", "report id 12 passport AB1234567"]) {
    assert.equal(detectSensitiveInput(text, open), true, text);
  }
});

test("two-digit years never produce a future date of birth", () => {
  const cue = { staffDraft: false, now: new Date("2026-12-01T12:00:00Z") };
  for (const text of ["12/05/27", "01/02/27", "5 Dec 27", "12/05/26", "01/02/36", "report for 01/02/27", "book a table on 12/05/27"]) {
    assert.equal(detectSensitiveInput(text, { ...draft, now: cue.now }), false, text);
    assert.equal(detectSensitiveInput(`dob ${text}`, cue), false, text);
  }
  for (const text of ["01/02/90", "12/05/37", "1 Feb 90"]) assert.equal(detectSensitiveInput(text, { ...draft, now: cue.now }), true, text);
});

test("a personal-detail cue runs the date-of-birth and postcode checks before staff management is opened", () => {
  for (const text of ["he was born 12/04/1990", "dob 1990-04-12", "birthday is 3 Mar 1985", "her postcode is SW1A 1AA", "post code E1 6AN", "address: 10 Road, M1 1AE", "Sam lives at EC1A 1BB"]) {
    assert.equal(detectSensitiveInput(text, open), true, text);
  }
  for (const text of ["weather for M1 1AE", "report for 2012-05-01", "book a table on 12/05/27", "events this weekend", "find staff Sam", "his birthday party is on 2026-12-05"]) {
    assert.equal(detectSensitiveInput(text, open), false, text);
  }
});

test("comma-split passports are caught and booking ids are allowed like report ids", () => {
  for (const text of ["passport 1234,5678,9", "passport 1234, 5678, 9", "1234,5678,9"]) assert.equal(detectSensitiveInput(text, open), true, text);
  for (const text of ["booking id 123456", "cancel booking 1234567", "show booking number 98765432"]) assert.equal(detectSensitiveInput(text, open), false, text);
  assert.equal(detectSensitiveInput("booking id 12 passport AB1234567", open), true);
});
