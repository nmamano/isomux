---------------------------------- MODULE MC ----------------------------------
EXTENDS RetryOnce
\* The history before the turn ends in the last turn's reply, or in a user
\* message an earlier lost turn left.
MCHistories ==
    {<<[k |-> "asst", of |-> "old"]>>,
     <<[k |-> "asst", of |-> "old"], [k |-> "user", of |-> "old"]>>}
===============================================================================
