/**
 * A process that says how much memory the graphics card has and ends, started by `downloads.ts`:
 * like the engine itself, what asks must not take PetPlay along when a driver crashes.
 */
import { graphicsMemory } from "./engine.ts";
import { LINE_MARK } from "./protocol.ts";

const bytes = await graphicsMemory(Deno.args[0]!);
Deno.stdout.writeSync(new TextEncoder().encode(`\n${LINE_MARK}${bytes}\n`));
Deno.exit(0);
