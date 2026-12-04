cd "$(dirname "$0")"
ulimit -v 4000000
for a in sendMessage setInstructions writeMemory; do
  echo "### $a: replies.cedar implies the replies-only property"
  timeout 300 ${CEDAR:-cedar} symcc --cvc5-path ${CVC5:-cvc5} --principal-type ApiToken --action "Action::\"$a\"" --resource-type Agent -s replies.cedarschema --counterexample implies --policies1 replies-wf.cedar --policies2 prop.cedar 2>&1 | head -16; echo "exit=${PIPESTATUS[0]}"
done
