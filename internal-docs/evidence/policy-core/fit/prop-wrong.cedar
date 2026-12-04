// A false property, to show a counterexample: a sender with no agents level fits nothing.
permit (principal is Sender, action == Action::"fit", resource is Agent)
when { principal.lv.agents > 0 };
