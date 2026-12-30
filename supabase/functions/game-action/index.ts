// BlackBaron Hold'em — `game-action` Edge Function (Phase 1 stub)
// ============================================================================
// Single authoritative entry point for game actions that must not be trusted
// to the browser: sitting down, betting, scratch tickets, loans.
//
// Phase 1 status: this function authenticates the caller, validates the
// request envelope, routes by action name — and then returns HTTP 501 for
// every action. No game state changes yet. The routing/auth/CORS shell is
// real so the client can be wired against the final contract now, and each
// handler below documents exactly what its Phase 2 implementation must do.
//
// Request contract:
//   POST /functions/v1/game-action
//   Authorization: Bearer <Supabase Auth access token (JWT)>
//   Content-Type: application/json
//   Body: { "action": "sit" | "act" | "scratch" | "loan", "payload": { ... } }
//
// Response contract:
//   200 { ok: true,  action, result }          (Phase 2+)
//   4xx/5xx { ok: false, error, action? }      (all phases; 501 in Phase 1)
//
// Secrets: SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are
// injected by the Supabase platform into the function environment. The
// service role key bypasses Row Level Security — it is read from env only,
// used only server-side, and never returned to or logged for the client.
// ============================================================================

import { createClient } from "jsr:@supabase/supabase-js@2";

const ACTIONS = ["sit", "act", "scratch", "loan"] as const;
type GameAction = (typeof ACTIONS)[number];

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isGameAction(value: unknown): value is GameAction {
  return typeof value === "string" &&
    (ACTIONS as readonly string[]).includes(value);
}

// ----------------------------------------------------------------------------
// Phase 2 handler designs (each currently returns 501 via notImplemented):
//
// sit — payload: { roomId, seatNo, buyIn }
//   Lock the seat row; verify it is empty and buyIn is within room limits
//   and the player's cash. Move buyIn cash -> tables_seats.stack, write a
//   ledger entry (kind "buy_in"), mark seat "seated". Leaving is the mirror
//   image (stack -> cash) and must refuse mid-hand except as sit-out.
//
// act — payload: { handId, move: fold|check|call|bet|raise|all_in, amount? }
//   The game loop. Verify it is the caller's turn (hands.actor_seat), the
//   move is legal for the street/current bet/stack, then apply it via the
//   place_bet RPC / direct service-role writes: update stack, committed,
//   pot, append hand_actions, advance turn or street, deal board cards from
//   the server-only deck. On hand end, evaluate + settle (settle_hand),
//   apply loan garnishment and the $2,000/day cap to net winnings, and
//   return each player only their own hole cards — never anyone else's.
//
// scratch — payload: {} (server decides everything)
//   Enforce the 6-hour cooldown and golden-ticket-every-8 rule from server
//   timestamps/counters, roll the prize server-side, credit via
//   credit_house_money (daily cap + entertainment overflow handled there).
//   The client only animates the result it is given.
//
// loan — payload: { kind: "request"|"repay", lenderId?, amount?, loanId? }
//   Validate amount/terms, snapshot fee (5%) and garnish rate (20% of
//   winnings) onto the loans row, move principal lender -> borrower with
//   ledger entries on both sides. Repayment debits borrower cash; partial
//   repayments and garnishment update amount_repaid until settled.
// ----------------------------------------------------------------------------

function notImplemented(action: GameAction): Response {
  return json(
    {
      ok: false,
      error: "not_implemented_phase1",
      action,
      message:
        `Action "${action}" is stubbed in Phase 1. ` +
        "Auth and routing are live; game logic lands in Phase 2.",
    },
    501,
  );
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    // Misconfigured deployment. Do not leak which variable is missing.
    console.error("game-action: missing Supabase environment configuration");
    return json({ ok: false, error: "server_misconfigured" }, 500);
  }

  // --- Verify the caller's JWT ---------------------------------------------
  // The browser sends its Supabase Auth access token. We verify it with the
  // anon-key client (auth.getUser validates signature + expiry against the
  // Auth server) and derive the player id from the token — never from the
  // request body, which a modified client could forge.
  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return json({ ok: false, error: "not_authenticated" }, 401);
  }

  const authClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });

  const { data: userData, error: userError } = await authClient.auth.getUser(
    token,
  );
  if (userError || !userData.user) {
    return json({ ok: false, error: "not_authenticated" }, 401);
  }
  const playerId = userData.user.id;

  // --- Parse and route ------------------------------------------------------
  let body: { action?: unknown; payload?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400);
  }

  if (!isGameAction(body.action)) {
    return json(
      {
        ok: false,
        error: "unknown_action",
        message: `Expected action to be one of: ${ACTIONS.join(", ")}`,
      },
      400,
    );
  }
  const action: GameAction = body.action;
  const payload =
    body.payload && typeof body.payload === "object" ? body.payload : {};

  // Service-role client: bypasses RLS, for authoritative writes in Phase 2.
  // Constructed only after the caller is authenticated. In Phase 1 it is
  // intentionally unused beyond proving the wiring — no state changes.
  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  });
  void serviceClient;
  void payload;

  console.log(`game-action: player=${playerId} action=${action} (phase1 stub)`);

  switch (action) {
    case "sit":
    case "act":
    case "scratch":
    case "loan":
      return notImplemented(action);
  }
});
