// "Start with empty records": the way out for an owner when the office cannot
// read the files of company sign-in and has no backup of them.

import type { CompanyDamageWire } from "../../shared/contract-shapes.ts";
import {
  companyDamage,
  companyStanding,
  emptyCompanyRecords,
  exemptCompanyMember,
} from "./accounts.ts";
import { copyDamagedFile } from "./files.ts";
import { emptyCompanySettings } from "./settings.ts";

// False, and nothing is written, when `lost` is not the damage of now: the page
// told the owner of another one, or the file was put back. Throws when a file
// cannot be written. The settings go last: until then everybody stays on hold
// when both are lost. Caller holds the auth mutex, and starts a turn of the
// check after it, which ends what the refused members have.
export function startWithEmptyRecords(
  lost: CompanyDamageWire,
  callerId: string,
): boolean {
  const now = companyDamage();
  if (now.records !== lost.records || now.settings !== lost.settings)
    return false;
  if (now.records) {
    copyDamagedFile("links.json");
    emptyCompanyRecords();
  }
  if (now.settings) {
    copyDamagedFile("settings.json");
    emptyCompanySettings();
  }
  // Only a session of the admin socket is open while the files are damaged, and
  // the use of its link could not save the mark (accounts.ts adminLinkUsed).
  // Without it a refused owner is out with this click.
  if (companyStanding(callerId) !== "open") exemptCompanyMember(callerId);
  return true;
}
