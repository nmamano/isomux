---------------------------------- MODULE MC ----------------------------------
EXTENDS Companion
\* The finding toggles and assumptions of each model come from its .cfg.
\* The apps are model values: no rule tells one from another.
AppSymmetry == Permutations(Apps)
\* MCAnyStart: the ablation of A8 (the member clicks and runs --unpair
\* while any start is under way), as a definition override in its .cfg.
NoStartUnderWay(own) == FALSE
=============================================================================
