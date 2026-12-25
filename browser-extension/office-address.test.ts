import { test, expect } from "bun:test";
import { officeAddress } from "./office-address";

// Task 40e8b78a: a member types the address without a scheme.
test("an address typed without a scheme gets https, or http on this computer; one that cannot pair gives undefined", () => {
  const cases: [string, string | undefined][] = [
    ["office.example.com", "https://office.example.com"],
    ["office.example.com:8443/", "https://office.example.com:8443"],
    ["  Office.Example.com \n", "https://office.example.com"],
    // An office on this computer serves plain HTTP.
    ["localhost:4000", "http://localhost:4000"],
    ["LOCALHOST:4000/", "http://localhost:4000"],
    ["127.0.0.1:4000", "http://127.0.0.1:4000"],
    ["[::1]:4000", "http://[::1]:4000"],
    // Only a name that is exactly localhost is this computer.
    ["localhost.example.com", "https://localhost.example.com"],
    // A typed scheme stays.
    ["https://office.example.com", "https://office.example.com"],
    ["http://localhost:4000", "http://localhost:4000"],
    ["https://localhost:4000", "https://localhost:4000"],
    // The pairing code never goes in clear text to another computer.
    ["http://office.example.com", undefined],
    ["ftp://office.example.com", undefined],
    ["https://office.example.com/settings", undefined],
    ["office.example.com/settings", undefined],
    ["office.example.com?a=b", undefined],
    ["me@office.example.com", undefined],
    ["https:/office.example.com", undefined],
    ["https://", undefined],
    ["office example", undefined],
    ["", undefined],
    ["  ", undefined],
  ];
  expect(cases.map(([typed]) => [typed, officeAddress(typed)])).toEqual(cases);
});
