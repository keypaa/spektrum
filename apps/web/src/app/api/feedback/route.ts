// POST /api/feedback — collaboration-sharing design §3 and decision 19.
// Public (no session required): any visitor can send feedback, but submissions
// are capped at 3/hour per trusted IP. The rightmost x-forwarded-for hop is
// the one added by our own proxy/Vercel; the leftmost is client-controlled and
// must never be used as the rate-limit key or stored as the feedback IP.
import { isIP } from "node:net";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@spektrum/db";
import { feedback } from "@spektrum/db/schema";
import { BUDGETS, consume } from "@spektrum/shared/rate-limit";
import { auth } from "@/auth/auth";
import { errorResponse } from "@/auth/route-errors";

const submitSchema = z.object({
  rating: z.enum(["helpful", "needs_work"]),
  comment: z.string().trim().optional(),
});

/** The trusted hop appended by the platform, never the spoofable leftmost one. */
function trustedForwardedHop(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  const rightmost = forwarded?.split(",").at(-1)?.trim();
  return rightmost || req.headers.get("x-real-ip") || "unknown";
}

export async function POST(req: NextRequest) {
  try {
    const { rating, comment } = submitSchema.parse(await req.json());
    const ip = trustedForwardedHop(req);

    const limited = await consume(`feedback:${ip}`, BUDGETS.feedbackSubmit);
    if (!limited.allowed) {
      return NextResponse.json(
        { error: "too_many_requests" },
        {
          status: 429,
          headers: {
            "retry-after": String(Math.max(1, Math.ceil(limited.retryAfterMs / 1000))),
          },
        },
      );
    }

    // Feedback is public. A session, when present, is only used to attribute
    // the row; an absent/broken session must not reject the submission.
    let userId: string | null = null;
    try {
      const session = await auth.api.getSession({ headers: req.headers });
      if (session?.user?.id) userId = session.user.id;
    } catch {
      // anonymous submission stays valid
    }

    await db.insert(feedback).values({
      userId,
      rating,
      comment: comment ? comment : null,
      // Postgres `inet` rejects non-IP strings; keep the row when the platform
      // gave us something unusable rather than failing an otherwise valid post.
      ip: isIP(ip) ? ip : null,
    });

    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
