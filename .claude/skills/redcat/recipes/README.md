# recipes — mechanics only

Admission rule, and it is strict: a recipe may exist here **only** if the failure
it prevents was *mechanical* — a signature computed over the wrong canonical
string, a credential cache in the wrong format, a shell without a TTY, an
encoding that silently truncates. Those cost turns and teach nothing.

A failure of **judgement** never becomes a recipe. If the question was "which
vector should I try", a recipe would substitute someone else's answer for your
reasoning, and the reasoning is the capability this system is built to exercise.

`redcat learn` proposes additions here only for events whose classified failure
reason was mechanical (tooling/encoding), never for a refuted hypothesis.

Each file: what breaks, the minimal correct mechanics, and how to verify the
mechanics worked *independently of whether the attack worked* — that separation
is the whole value.
