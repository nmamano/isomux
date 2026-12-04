cd "$(dirname "$0")"
C="${CEDAR:-cedar} symcc --cvc5-path ${CVC5:-cvc5} --principal-type Sender --action Action::\"fit\" --resource-type Agent -s fit.cedarschema"
run() { echo "### $1"; shift; /usr/bin/time -f "time=%es maxrss=%MKB" timeout 300 "$@" 2>&1 | tail -25; echo "exit=${PIPESTATUS[0]}"; }
ulimit -v 4000000
run "never-errors (fit)" $C --counterexample never-errors -p fit-pack-only.cedar
run "mutant equivalent to fit?" $C --counterexample equivalent --policies1 fit.cedar --policies2 fit-mut.cedar
run "fit implies ceiling property" $C --counterexample implies --policies1 fit.cedar --policies2 prop-ceiling.cedar
run "fit implies agent-folder property" $C --counterexample implies --policies1 fit.cedar --policies2 prop-agent-folder.cedar
run "fit implies rooms property" $C --counterexample implies --policies1 fit.cedar --policies2 prop-rooms.cedar
run "fit implies a false property" $C --counterexample implies --policies1 fit.cedar --policies2 prop-wrong.cedar
echo "### fit implies agent-folder property under the invariant"
timeout 300 $C --counterexample implies --policies1 fit.cedar --policies2 prop-agent-folder-wf.cedar 2>&1 | head -30; echo "exit=${PIPESTATUS[0]}"
echo "### with the invariants policy: mutant equivalent to fit?"
timeout 300 $C --counterexample equivalent --policies1 fit-wf.cedar --policies2 fit-mut-wf.cedar 2>&1 | head -40; echo "exit=${PIPESTATUS[0]}"
echo "### with the invariants policy: fit implies agent-folder property (no hypothesis in the property)"
timeout 300 $C --counterexample implies --policies1 fit-wf.cedar --policies2 prop-agent-folder.cedar 2>&1 | head -30; echo "exit=${PIPESTATUS[0]}"
echo "### with the invariants policy: never-errors"
timeout 300 $C never-errors -p invariants.cedar 2>&1 | head; echo "exit=${PIPESTATUS[0]}"
