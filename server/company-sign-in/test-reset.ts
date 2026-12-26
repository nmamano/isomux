// What a restart of the office forgets or reads again, for the test harness.

import { _testResetCompanyAccounts } from "./accounts.ts";
import { _testResetCompanyChecks } from "./check.ts";
import { _testResetCompanyFiles } from "./files.ts";
import { _testResetCompanyHttp } from "./http.ts";
import { _testResetGroupsKnown } from "./known-groups.ts";
import { _testResetOffers } from "./offers.ts";
import { _testResetPendingKey } from "./pending-cookie.ts";
import { _testResetProviderCache } from "./provider.ts";
import { _testResetCompanySeats } from "./seats.ts";
import { _testResetCompanySettings } from "./settings.ts";
import { _testResetWaiting } from "./waiting.ts";

export function _testResetCompanySignIn(): void {
  _testResetCompanyChecks();
  _testResetCompanyFiles();
  _testResetCompanySettings();
  _testResetCompanyAccounts();
  _testResetPendingKey();
  _testResetProviderCache();
  _testResetOffers();
  _testResetGroupsKnown();
  _testResetCompanySeats();
  _testResetCompanyHttp();
  _testResetWaiting();
}
