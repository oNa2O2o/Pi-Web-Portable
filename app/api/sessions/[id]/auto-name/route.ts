import { NextResponse } from "next/server";
import { getRpcSession, startRpcSession } from "@/lib/rpc-manager";
import { resolveSessionPath } from "@/lib/session-reader";
import { errorMessage, httpErrorStatus } from "@/lib/errors";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  try {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const existing = getRpcSession(id);
    const { session } = existing?.isAlive()
      ? { session: existing }
      : await startRpcSession(id, filePath, undefined);

    // globalThis keeps wrappers alive across dev hot reloads; older instances
    // may predate waitUntilReady(), but those have already completed startup.
    await session.waitUntilReady?.();
    const result = await session.regenerateSessionTitle();

    if (!result || !session.isAlive()) {
      return NextResponse.json(
        { error: "The session or its name changed while the title was being generated. Please try again." },
        { status: 409 },
      );
    }

    return NextResponse.json({ ...result, usage: result.usage ?? null });
  } catch (error) {
    return NextResponse.json(
      { error: errorMessage(error) },
      { status: httpErrorStatus(error) },
    );
  }
}
