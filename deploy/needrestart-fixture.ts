import { spawnSync } from "child_process";

// needrestart's view of a conf.d: a base override_rc (a few of its shipped
// defaults), then every *.conf in sorted order, evaluated as needrestart does.
// Prints one `<unit> <restart>` line per unit, 1 = needrestart restarts it,
// then `keys <n>` for the size of the override hash.
const NEEDRESTART_PL = String.raw`
use strict;
use warnings;
our %nrconf;
$nrconf{defno} = 0;
$nrconf{override_rc} = {
    qr(^dbus) => 0,
    qr(^user@\d+\.service) => 0,
    qr(^docker) => 0,
};
my $dir = shift @ARGV;
foreach my $fn (sort <$dir/*.conf>) {
    eval do { local(@ARGV, $/) = $fn; <>};
    die "Error parsing $fn: $@" if($@);
}
foreach my $rc (@ARGV) {
    my $restart = !$nrconf{defno};
    foreach my $re (keys %{$nrconf{override_rc}}) {
        next unless($rc =~ /$re/);
        $restart = $nrconf{override_rc}->{$re};
        last;
    }
    print "$rc ", ($restart ? 1 : 0), "\n";
}
print "keys ", scalar(keys %{$nrconf{override_rc}}), "\n";
`;

export function needrestartDecides(
  confDir: string,
  units: string[],
): { code: number; out: string; restart: Map<string, boolean>; keys: number } {
  const res = spawnSync("perl", ["-", confDir, ...units], {
    input: NEEDRESTART_PL,
    encoding: "utf8",
  });
  const restart = new Map<string, boolean>();
  let keys = -1;
  for (const line of res.stdout.split("\n")) {
    const [name, v] = line.split(" ");
    if (name === "keys") keys = Number(v);
    else if (name) restart.set(name, v === "1");
  }
  return {
    code: res.status ?? -1,
    out: `${res.stdout}${res.stderr}`,
    restart,
    keys,
  };
}
