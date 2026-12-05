------------------------------- MODULE MCCopies -------------------------------
(* Values for the root copy models: the three root copies, in the order   *)
(* the command installs them.                                              *)
EXTENDS RootCopies, TLC

MCFiles == <<"isomux-member-user", "isomux-member-runner@.service", "isomux-rescue">>
===============================================================================
