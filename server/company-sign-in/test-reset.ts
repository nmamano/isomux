// What a restart of the office forgets or reads again, for the test harness.

import { _testResetCompanyAccounts } from "./accounts.ts";
import { _testResetCompanyChecks } from "./check.ts";
import { _testResetCompanyFiles } from "./files.ts";
import { _testResetCompanyHttp } from "./http.ts";
import { _testResetOffers } from "./offers.ts";
import { _testResetPendingKey } from "./pending-cookie.ts";
import { _testResetProviderCache } from "./provider.ts";
import { _testResetCompanySettings } from "./settings.ts";

export function _testResetCompanySignIn(): void {
  _testResetCompanyChecks();
  _testResetCompanyFiles();
  _testResetCompanySettings();
  _testResetCompanyAccounts();
  _testResetPendingKey();
  _testResetProviderCache();
  _testResetOffers();
  _testResetCompanyHttp();
}
