import assert from "node:assert/strict";
import test from "node:test";
import { completionPayload, EMPTY_PROFILE, validateCompletion, editPayload, formatRolePay, groupRoles, maskedPassport, missingRequiredDocuments, validateDocumentFile, validateProfile, validateRegistration } from "./staff-profile.mjs";

const valid = { given_name: "Jamie", family_name: "O'Neil", date_of_birth: "1990-02-03", passport_number: "p1234567", address_line1: "1 High St", address_line2: "", city: "Leeds", postcode: "LS1 4AB", country: "GB", start_date: "2026-12-01", salary_type: "hourly", salary_amount: "12.50", probation_months: "3", email: "j@example.com", password: "a-long-private-password", password_confirmation: "a-long-private-password", staff_role_id: "2" };

test("a complete registration is valid and each mandatory field is individually required", () => {
  const role = { id: 2, branch: "Kitchen", access_level: "staff" };
  assert.deepEqual(validateRegistration(valid, role), {});
  for (const field of ["given_name", "family_name", "date_of_birth", "passport_number", "address_line1", "city", "postcode", "start_date", "salary_amount", "probation_months", "email", "password", "staff_role_id"]) {
    const errors = validateRegistration({ ...valid, [field]: "" }, role);
    assert.ok(errors[field], `${field} should be required`);
  }
});

test("Management must use a fixed salary; amounts, probation and dates are bounded", () => {
  assert.ok(validateRegistration(valid, { id: 3, branch: "Management", access_level: "manager" }).salary_type);
  assert.ok(validateProfile({ ...valid, salary_amount: "0" }).salary_amount);
  assert.ok(validateProfile({ ...valid, salary_amount: "1.234" }).salary_amount);
  assert.ok(validateProfile({ ...valid, probation_months: "13" }).probation_months);
  assert.ok(validateProfile({ ...valid, date_of_birth: "1990-02-30" }).date_of_birth);
  assert.ok(validateProfile({ ...valid, date_of_birth: "2999-01-01" }).date_of_birth);
});

test("roles group by branch and area; passport masks to the last three characters", () => {
  const groups = groupRoles([{ id: 1, branch: "Kitchen", area: "Kitchen" }, { id: 2, branch: "Front of house", area: "Floor" }, { id: 4, branch: "Front of house", area: "Floor" }]);
  assert.deepEqual(groups.map((g) => [g.label, g.roles.length]), [["Kitchen", 1], ["Front of house · Floor", 2]]);
  assert.equal(maskedPassport("p1234567"), "****567");
  assert.equal(maskedPassport("123"), "****");
});

test("edit sends only changed fields with the version, and keeps hidden values unless typed", () => {
  const original = { given_name: "Alex", probation_months: "3", passport_number: "", staff_role_id: "1" };
  const form = { ...original, probation_months: "6" };
  assert.deepEqual(editPayload(form, original, "v1"), { expected_updated_at: "v1", probation_months: 6 });
  assert.equal(editPayload({ ...form, passport_number: "NEW12345" }, original, "v1").passport_number, "NEW12345");
});

test("documents and role pay helpers", () => {
  assert.deepEqual(missingRequiredDocuments({ passport: {}, cv: {} }), ["right_to_work", "tax_number"]);
  assert.match(validateDocumentFile({ type: "text/html", size: 5 }), /PDF/);
  assert.match(validateDocumentFile({ type: "application/pdf", size: 5 * 1024 * 1024 }), /4 MB/);
  assert.equal(validateDocumentFile({ type: "image/png", size: 100 }), "");
  assert.equal(formatRolePay({ pay_type: "fixed", annual_salary: "52000", hourly_rate: null }), "Fixed annual salary, £52,000.00");
  assert.equal(formatRolePay({ pay_type: "fixed", annual_salary: null }), "Fixed annual salary");
  assert.equal(formatRolePay({ pay_type: "hourly", hourly_rate: "12.5" }), "£12.50");
});

test("completionPayload sends every mandatory field, the job role and the version, and no credentials", () => {
  const form = { ...EMPTY_PROFILE, given_name: "Alex", family_name: "Example", date_of_birth: "1990-02-03", passport_number: "P1234567", address_line1: "1 High St", city: "Leeds", postcode: "LS1 4AB", start_date: "2026-12-01", salary_amount: "12.50", probation_months: "3", staff_role_id: "2" };
  const payload = completionPayload(form, "v1");
  assert.equal(payload.staff_role_id, 2);
  assert.equal(payload.expected_updated_at, "v1");
  assert.equal(payload.probation_months, 3);
  for (const key of ["email", "password", "password_confirmation", "address_line2"]) assert.equal(key in payload, false);
  assert.deepEqual(validateCompletion(form, { id: 2, branch: "Kitchen", access_level: "staff" }), {});
});

test("validateCompletion flags an empty form and a non-fixed Management salary", () => {
  const empty = validateCompletion(EMPTY_PROFILE, undefined);
  for (const key of ["given_name", "passport_number", "salary_amount", "staff_role_id"]) assert.ok(empty[key], key);
  const form = { ...EMPTY_PROFILE, staff_role_id: "3" };
  assert.equal(validateCompletion(form, { id: 3, branch: "Management", access_level: "manager" }).salary_type, "Management salary is fixed.");
});
