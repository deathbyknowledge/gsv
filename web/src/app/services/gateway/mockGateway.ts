/**
 * A gateway that lives in this tab, so Zen's states can be looked at on demand.
 *
 * Development only. GatewayProvider installs it when the page runs on the Vite dev server with
 * `?mock=1` (http://localhost:5180/?mock=1); production builds drop this module. The choice sticks to
 * the tab, since Instrument rewrites the URL on navigation, and `?mock=0` turns it off again. A seeded
 * session lands straight in Zen signed in; with storage cleared, any username and password sign in, and so does any
 * six-digit email code except 000000. Settings → Account adds a first password once per tab.
 * `?fresh=1` is a brand-new space instead: no conversation, and signing in wakes Ship the way the
 * Kernel does, a quiet beat, a long think, then the welcome landing whole.
 * `?fresh=starters` is a fresh space whose welcome is the starters sketch (see /starters below).
 * `?fresh=setup` is a fresh space that first sets up without a password, as an operator-created space whose owner
 * signs in by email does; signing out afterwards shows email sign-in. `?fresh=signup` arrives from self-signup
 * instead, which already agreed to the terms, and `?fresh=signup-error` fails that first setup once.
 * `?fresh=0` returns to the seeded conversation.
 * Of the config, this browser keeps only the Language preference, so Settings can switch the
 * interface language; other settings refuse to save.
 * The real GSVClient runs unchanged over an in-memory WebSocket, so the frames, statuses and signals
 * are the ones the wire would carry, in the order the gateway emits them: stream events, run output,
 * typed history records, tool signals, ledger rows and the message stream. Fixtures are the plain
 * objects below.
 *
 * Typed into the prompt:
 *   /run       a scripted run: Ship thinks, checks the studio disk, reads your backup notes, dry-runs
 *              the sync, then streams a reply about what it found (one to three seconds a step)
 *   /run-long  nine steps across both places, one of them failing and retried, then the reply
 *   /run-updates  the long run with two progress messages before the final reply, all in one run
 *   /run-old   the short run with no recorded purposes, to compare the generated descriptions
 *   /think     Ship starts the first step and holds it, with no words yet, until /reply or /stream
 *   /stream    a multi-paragraph answer streams in, word by word (finishing an open step first)
 *   /reply     a plain reply is committed (finishing an open step first)
 *   /table     a reply with a table, linking a note that has one too
 *   /approve, /approve-old   a shell approval, with and without a purpose
 *   /approve-mail, /approve-file   an email or file approval; y/n decides, a new message interrupts
 *   /approve-publish   a publish to the open network carrying a picture; y/n decides
 *   /approve-request, /approve-request-old   a message request to someone new, with and without a purpose
 *   /starters  a sketch of a welcome that opens with three things Ship can start right now: each Ship
 *              message offers replies to tap, and any answer, tapped or typed, moves it to the next step
 *   record     a voice recording transcribes to a fixed sentence after a moment, so send and pause can be tried
 *   anything else is committed as your message and answered briefly a second later
 */
import type { EventRecord, EventSource, EventSourceAddArgs } from "@humansandmachines/gsv/protocol";
import type { NoticeRule, ResponsibilitySourcePolicy } from "@humansandmachines/gsv/protocol";
import { GSVClient, type GsvPeerInfo } from "@humansandmachines/gsv/client";
import type { ProfileState } from "@humansandmachines/gsv/protocol";
import { contactSendMessageId } from "@humansandmachines/gsv/protocol/stable-id";
import {
  wireFrameSchemas,
  buildBinaryFrame,
  BINARY_FRAME_DATA,
  BINARY_FRAME_END,
  type AccountSummary,
  type AiTextContent,
  type ApproachSummary,
  type ContactSendResult,
  type ContactSummary,
  type DevicePairing,
  type ConversationInboxEntry,
  type AiThinkingContent,
  type AiToolCall,
  type ConnectResult,
  type ConversationMessage,
  type ConversationSummary,
  type JsonObject,
  type JsonValue,
  type ProcContextState,
  type ProcHilRequest,
  type ProcHistoryRecord,
  type ProcHistoryRecordData,
  type ProcHistoryRecordsResult,
  type ProcListEntry,
  type ProcMessageMetadata,
  type ResponsibilityRecord,
  type ScheduleRecord,
  type SysLedgerLine,
  type SysTargetSummary,
  type AiTranscriptionCreateResult,
  type FileResourceReference,
  type FsReadResult,
  type FsTransferSendResult,
  type SysTokenCreateResult,
} from "@humansandmachines/gsv/protocol";
import { z } from "zod";

const MOCK_FLAG = "gsv.ui.mock";
const FRESH_FLAG = "gsv.ui.mock.fresh";
const SET_UP_FLAG = "gsv.ui.mock.set-up";
const FIRST_RUN_SEEN = "gsv.mock.first_run_seen";
/** The session service's persisted token (sessionService.ts); seeding one is how the mock signs in without the form. */
const SESSION_TOKEN_KEY = "gsv.ui.session.token.v1";
const SEEDED_TOKEN_ID = "mock-session";

/** Without a browser and its storage (tests, for instance) there is no mock. */
export function mockGatewayRequested(): boolean {
  try {
    const asked = new URLSearchParams(window.location.search).get("mock");
    if (asked === "1") window.sessionStorage.setItem(MOCK_FLAG, "1");
    if (asked === "0") {
      window.sessionStorage.removeItem(MOCK_FLAG);
      forgetSeededSession();
    }
    return window.sessionStorage.getItem(MOCK_FLAG) === "1";
  } catch {
    return false;
  }
}

/** A fresh space sticks to the tab like the mock itself, and so does the welcome it was asked for. */
type FreshSetup = "setup" | "signup" | "signup-error";
const FRESH_SETUPS: readonly string[] = ["setup", "signup", "signup-error"] satisfies FreshSetup[];
const freshSetup = (value: string | null): value is FreshSetup => value !== null && FRESH_SETUPS.includes(value);

function freshRequested(): "welcome" | "starters" | FreshSetup | null {
  try {
    const asked = new URLSearchParams(window.location.search).get("fresh");
    if (asked === "1" || asked === "starters" || freshSetup(asked)) {
      window.sessionStorage.setItem(FRESH_FLAG, asked);
      window.sessionStorage.removeItem(SET_UP_FLAG);
      window.localStorage.removeItem(FIRST_RUN_SEEN);
      if (freshSetup(asked)) forgetSeededSession();
    }
    if (asked === "0") window.sessionStorage.removeItem(FRESH_FLAG);
    const kept = window.sessionStorage.getItem(FRESH_FLAG);
    return kept === "starters" || freshSetup(kept) ? kept : kept === "1" ? "welcome" : null;
  } catch {
    return null;
  }
}

export function createMockGatewayClient(peer: GsvPeerInfo): GSVClient {
  try {
    if (!freshSetup(fresh) && !window.localStorage.getItem(SESSION_TOKEN_KEY)) {
      window.localStorage.setItem(SESSION_TOKEN_KEY, JSON.stringify({ username: "esteve", tokenId: SEEDED_TOKEN_ID, token: "mock-session-token", expiresAt: null }));
    }
  } catch {
    // Without storage the form still signs in.
  }
  return new GSVClient({ peer, WebSocket: MockSocket });
}

/** The real gateway would only reject the mock's token; drop it so leaving mock mode goes straight to the form. */
function forgetSeededSession(): void {
  const stored = window.localStorage.getItem(SESSION_TOKEN_KEY);
  if (stored && z.object({ tokenId: z.literal(SEEDED_TOKEN_ID) }).safeParse(JSON.parse(stored)).success) window.localStorage.removeItem(SESSION_TOKEN_KEY);
}

/* ---------- fixtures ---------- */

const OWNER = { uid: 1000, username: "esteve", home: "/home/esteve" };
const SHIP = { pid: "p-ship", uid: 1001, username: "ship", home: "/home/ship" };
const PROFILE_URL = `https://${OWNER.username}.ship.space`;
/** The owner's own profile: the starting profile, published with an empty bio, editable in memory. */
let ownProfile: ProfileState = {
  revision: 1, url: PROFILE_URL, fields: { displayName: OWNER.username, about: "", contactPolicy: "requests" }, cid: "bafyreimockprofile1", handle: OWNER.username,
};
const HELPER = { pid: "p-helper", label: "tidy the notes archive" };
const SHIP_CONVERSATION = "c-ship";
/** The config this browser keeps for the mock, with its storage key: the owner's language. */
const STORED_CONFIG = new Map([
  [`users/${OWNER.uid}/ui/welcome_card_seen`, FIRST_RUN_SEEN],
  [`users/${OWNER.uid}/ui/profile_intro_seen`, "gsv.mock.profile_intro_seen"],
  [`users/${OWNER.uid}/locale/language`, "gsv.mock.language"],
]);
const mockEventSources: EventSource[] = [
  { sourceId: "src_backups", name: "backups", label: "Backups", notify: "messenger", ship: "none", shipChoices: ["none", "context", "wake"], webhook: "none", enabled: true, lastEventAtMs: Date.now() - 2 * 3_600_000, expectEveryMs: 86_400_000, createdBy: "ship", updatedAtMs: Date.now() },
  { sourceId: "src_github", name: "github", label: "GitHub", notify: "none", ship: "wake", shipChoices: ["none", "context", "wake"], webhook: "hmac", hmac: { header: "x-hub-signature-256", encoding: "hex", prefix: "sha256=", idHeader: "x-github-delivery", typeHeader: "x-github-event" }, enabled: true, lastEventAtMs: Date.now() - 40 * 60_000, createdBy: "person", updatedAtMs: Date.now() },
];

const MOCK_EVENTS: EventRecord[] = [
  { sourceId: "src_backups", eventId: "2026-11-02", title: "Nightly backup failed", preview: "Disk full on nas-01, 3 of 12 folders copied", body: "rsync: write failed on /backup/photos: No space left on device (28)\nCopied 3 of 12 folders in 14 minutes.", emittedBy: "client", receivedAtMs: Date.now() - 2 * 3_600_000 },
  { sourceId: "src_backups", eventId: "2026-11-01", title: "Nightly backup finished", preview: "12 folders, 41 GB", emittedBy: "schedule", receivedAtMs: Date.now() - 26 * 3_600_000 },
  { sourceId: "src_github", eventId: "evt_8123", title: "gsv: pull request opened", preview: "Fix the first-run hint on small screens", emittedBy: "webhook", receivedAtMs: Date.now() - 40 * 60_000 },
];

const MODEL = { api: "anthropic-messages", provider: "anthropic", model: "claude-sonnet-4-5", responseModel: "claude-sonnet-4-5-20250929" };

/** A wall-clock instant some days back, so the conversation always spans yesterday and today. */
function at(daysAgo: number, hour: number, minute: number): number {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  date.setHours(hour, minute, 0, 0);
  return date.getTime();
}

const LINES: [who: "you" | "ship", createdAt: number, text: string][] = [
  ["you", at(1, 9, 12), "Can you pull the notes from yesterday's call with Mara and put the action items somewhere I'll find them?"],
  ["ship", at(1, 9, 13), "Done. Three action items are in /home/esteve/notes/mara.md: the deck for Thursday, the intro to Lena, and the follow-up on pricing. The full call notes are in ~/notes/calls/. I set a reminder for the deck on Wednesday evening."],
  ["you", at(1, 12, 2), "Paste the paragraph I need to send Lena so I can copy it as is."],
  ["ship", at(1, 12, 2), "Here it is, exactly as you drafted it:\n\n```\nHi Lena, thanks again for Tuesday. As discussed, I'll send the revised deck by Thursday and loop Mara in on the pricing thread so we can close the quote before the end of the week.\nBest, Alex\n```"],
  ["you", at(1, 18, 40), "What's still open from this week?"],
  ["ship", at(1, 18, 40), "Two things. The pricing follow-up with Mara, and the studio backup, which has failed since Monday because the drive is nearly full."],
  ["you", at(0, 8, 5), "Morning. Anything I should know before the standup?"],
  ["ship", at(0, 8, 6), "Nothing urgent. The studio backup ran clean overnight after I cleared the old build caches, and Lena replied about the intro; she is in. Standup is at 9:30."],
  ["ship", at(0, 8, 7), "If you want to look at the backup yourself: the script is ~/notes/backup.sh, last night's run is at the end of ~/notes/sync.log, and ~/notes/drive.png shows the drive after the cleanup. The quote for a bigger drive is in ~/notes/studio.pdf."],
];

const WELCOME = "Hi, I'm Ship. I'm here to do the things you'd rather not deal with: booking restaurants, planning trips, sorting out emails, managing your calendar, even making purchases and tracking parcels for you. Tell me a little about yourself. What do you do, and is there anything I can help with?";
const FIRST_THOUGHT = "A new owner, and the welcome responsibility comes first. I know nothing about them yet, so the brief says to introduce myself briefly, ask them to introduce themselves, then yield and wait for the reply.";
const SHORT_REPLY = "Done. The action items are in your notes under Mara, and the reminder is set for Wednesday evening.";
const ECHO_REPLY = "Noted. I will take care of it and let you know when it is done.";
const TABLE_REPLY = [
  "Here are the plans from the pricing call, side by side.",
  "| Plan | Monthly | Seats | Support |\n| --- | ---: | ---: | --- |\n| Starter | €12 | 3 | Email |\n| Studio | €29 | 10 | Email and chat |\n| Agency | €79 | 50 | A named contact |\n| Enterprise | On request | Unlimited | A named contact, around the clock |",
  "Studio covers the team you have now; Agency only pays off past twelve people. Mara's notes from the call are in /home/esteve/notes/calls/mara-pricing.md.",
].join("\n\n");

/*
 * The starters sketch: the welcome offers two things Ship can start right now and a way to get to know
 * the person first. A task is taps until a result is on screen; getting to know them is one tapped answer
 * and one written one, then three tasks made from both. Each result ends in what Ship can do next, one of
 * which is always keeping at it, and that is when it asks where to tell them. Ship would write these lines
 * itself; its brief would set only the shape. The places, products and prices are made up.
 */
const STARTERS = ["Plan my weekend", "Don't let me forget", "Get to know me first"];
/** One more starter, offered once a first task is done. */
const STARTERS_LATER = "Find the best deal";
const STARTERS_GREETING = "Hi, I'm Ship.";
const STARTERS_FIRST_THOUGHT = "A new owner, and the welcome responsibility comes first. The brief says to greet them, offer two things I can start right now and a way to get to know them first, then mark the welcome waiting and yield.";
const STARTERS_OFFER = "I take things off your plate and actually get them done.\n\nAnything you've been putting off? Or just tell me what's on your mind today.";
const STARTERS_DONE = "That's all for now";
const STARTERS_MESSENGERS = ["WhatsApp", "Telegram", "Keep it here"];
const STARTERS_WHEN = ["Tomorrow morning", "This weekend", "Next week"];
/** The city the browser's clock is set to, the one thing Ship knows before the first answer. */
function startersCity(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone.split("/").pop()?.replaceAll("_", " ") ?? "Lisbon";
}
/** Two sets each, so asking for others shows something different once. */
type StartersOption = [name: string, detail: string];
const STARTERS_WEEKEND: StartersOption[][] = [
  [["Rooftop pasta class at Casa Nube", "13:30 · €28"], ["Paper Lantern Market at the old tram depot", "11:00 · free"], ["Sunset concert on the Harbour Steps", "19:00 · €12"]],
  [["Tasting walk through the Tile Quarter", "12:00 · €18"], ["Kite morning on North Beach", "10:00 · free"], ["Open-air cinema in the Botanic Garden", "21:00 · €9"]],
];
const STARTERS_DEALS: StartersOption[][] = [
  [["Northwind One", "€129"], ["Halden Lite", "€89"], ["Brio Basic", "€54"]],
  [["Kestrel Two", "€119"], ["Marlow Go", "€79"], ["Pico Mini", "€49"]],
];
const STARTERS_DEAL_RANKS = ["Best overall", "Best value", "Cheapest that's still good"];
const STARTERS_DAYS = ["Work", "Studies", "Family & home"];
const STARTERS_OTHER_TASK = "Something else";
/** A task made for the person: its first result, the reply that keeps Ship at it, and what Ship then keeps doing. */
type StartersTask = [label: string, result: string, keep: string, kept: string];
/** What anyone would ask after hearing how their days go, and the three tasks Ship offers once it knows. */
type StartersFit = { follow: string; tasks: StartersTask[] };
const STARTERS_WEEK: StartersTask = ["Plan my week", "A first cut of your week:\n\n1. The two things that matter most, first\n2. One evening with nothing booked\n3. What can wait, parked for next week", "Plan it each Monday", "Every Monday at 8:00 I'll send you the week, with what slipped from the last one."];
/** One for each of STARTERS_DAYS, in that order. */
const STARTERS_FITS: StartersFit[] = [
  { follow: "What do you do?", tasks: [
    STARTERS_WEEK,
    ["Follow-up reminders", "Three follow-ups people lose track of:\n\n1. Quotes sent and never answered\n2. Invoices past their date\n3. Introductions you promised\n\nGive me yours and I'll hold them.", "Chase them weekly", "Every Thursday I'll tell you who still owes you an answer."],
    ["Find new clients", "Three places to look this week:\n\n1. **Northside Makers Fair** · stalls open until Friday\n2. **Harbour Business Breakfast** · Tuesday 8:00\n3. **Tile Quarter directory** · free listing", "Watch for more", "I'll look every week and tell you when something new fits."],
  ] },
  { follow: "What are you studying?", tasks: [
    ["Plan my exam weeks", "A first plan, working back from the exams:\n\n1. **Three weeks out**: one pass through every topic\n2. **Two weeks out**: past papers, timed\n3. **Last week**: only what you got wrong", "Keep me on track", "Every evening I'll ask what you covered and move the plan when a day slips."],
    ["Deadline reminders", "Give me the dates and I'll hold them. Three I'd set for each:\n\n1. A week before it's due\n2. The evening before\n3. The morning itself, until it's handed in", "Set all three", "I'll remind you a week ahead and the evening before, and keep asking until it's handed in."],
    ["Find practice exams", "Three sets to practise on:\n\n1. **Open Course Bank** · 240 questions with answers\n2. **Past Papers Library** · five years, timed\n3. **Study Circle drills** · 20 a day", "Daily 10 questions", "Every day at 18:00 I'll send you ten, weighted to what you get wrong."],
  ] },
  { follow: "Who's at home?", tasks: [
    ["Plan a family Sunday", "Three for Sunday that work with children:\n\n1. **Puppet morning at the old tram depot** · 11:00 · €6\n2. **Kite field on North Beach** · all day · free\n3. **Pancake workshop at Casa Nube** · 16:00 · €12", "Plan every weekend", "Every Thursday I'll send you three ideas for the weekend."],
    ["Meal plan this week", "Five dinners from one shop:\n\n1. **Mon** tomato rice · **Tue** oven fish\n2. **Wed** lentil soup · **Thu** omelette night\n3. **Fri** homemade pizza", "Plan it every week", "Every Saturday morning I'll send next week's dinners and the shopping list."],
    ["Birthday reminders", "Give me the names and dates and I'll hold them. For each one:\n\n1. Two weeks before, with gift ideas\n2. Three days before, in case nothing is bought\n3. On the morning itself", "Set them up", "I'll remind you two weeks before each one, with ideas, and again on the day."],
  ] },
];
/** When they describe their days in their own words. */
const STARTERS_FIT_OTHER: StartersFit = { follow: "What does a normal week look like?", tasks: [
  STARTERS_WEEK,
  ["Keep me on track", "Tell me the one thing you want done this month and I'll break it down:\n\n1. This week's step\n2. What could get in the way\n3. When I check in", "Check in weekly", "Every Sunday evening I'll ask how it went and set the next step."],
  ["Find it for me", "Tell me what you've been meaning to look up. Three things people hand me:\n\n1. The best option under a budget\n2. What's on nearby\n3. Who to call for a repair", "Keep looking", "I'll keep looking and tell you when something better turns up."],
] };

type StartersStep = "opener" | "weekend-where" | "weekend-city" | "weekend-result" | "deal-what" | "deal-result" | "remember-what" | "remember-when" | "know-days" | "know-more" | "know-tasks" | "know-result" | "messenger" | "more";
/** Where the sketch stands: the question on offer, the starters already taken, what the current one is about, which set of results (or which fitted task) is showing, and the tasks made for the person. */
type StartersState = { step: StartersStep; used: readonly string[]; subject: string; round: number; fit?: StartersFit };
/** What Ship sends next: an optional progress line first, in the same run, then the message and its replies. */
type StartersTurn = { progress?: string; text: string; choices?: string[] };
type StartersMove = { turn: StartersTurn; next: StartersState | null };
const STARTERS_OPENER: StartersState = { step: "opener", used: [], subject: "", round: 0 };

function startersWeekend(state: StartersState): StartersTurn {
  const options = STARTERS_WEEKEND[state.round % STARTERS_WEEKEND.length];
  const lines = options.map(([name, detail], index) => `${index + 1}. **${name}** · ${detail}`);
  return { text: `Three for Saturday in ${state.subject}:\n\n${lines.join("\n")}\n\nWhat next?`, choices: ["Book the first", "Remind me Friday", "Other ideas"] };
}

function startersDeals(state: StartersState): StartersTurn {
  const options = STARTERS_DEALS[state.round % STARTERS_DEALS.length];
  const lines = options.map(([name, detail], index) => `${index + 1}. **${STARTERS_DEAL_RANKS[index]}**: ${name} · ${detail}`);
  return { text: `Three picks for ${state.subject}:\n\n${lines.join("\n")}\n\nWhat next?`, choices: ["Watch the price", "Buy the first", "Other options"] };
}

/** What Ship does with `answer`, tapped or typed, at the step `state` is on. */
function startersMove(state: StartersState, answer: string): StartersMove {
  const said = answer.trim();
  const picked = (choice: string) => said.toLowerCase() === choice.toLowerCase();
  /* every first task ends in something Ship keeps doing, so it ends by asking where to report */
  const askWhere = (line: string): StartersMove => ({
    turn: { text: `${line} Where should I tell you?`, choices: STARTERS_MESSENGERS },
    next: { ...state, step: "messenger" },
  });
  const begin = (starter: string, step: StartersStep, subject = ""): StartersState => ({ step, used: [...state.used, starter], subject, round: 0 });
  const weekendIn = (city: string): StartersMove => {
    const next: StartersState = { ...state, step: "weekend-result", subject: city };
    return { turn: { progress: `Looking at what's on in ${city} this weekend…`, ...startersWeekend(next) }, next };
  };
  const fit = state.fit ?? STARTERS_FIT_OTHER;
  const fitted = fit.tasks.map(([label]) => label);
  switch (state.step) {
    case "opener":
    case "more":
      if (state.step === "more" && picked(STARTERS_DONE)) return { turn: { text: "All set. I'm here when you need me." }, next: null };
      if (picked(STARTERS[0])) return { turn: { text: "Where will you be?", choices: [startersCity(), "Somewhere else"] }, next: begin(STARTERS[0], "weekend-where") };
      if (picked(STARTERS[1])) return { turn: { text: "What's the thing?" }, next: begin(STARTERS[1], "remember-what") };
      if (picked(STARTERS[2])) return { turn: { text: "Gladly. What fills most of your days?", choices: STARTERS_DAYS }, next: begin(STARTERS[2], "know-days") };
      if (picked(STARTERS_LATER)) return { turn: { text: "What are you looking to buy?" }, next: begin(STARTERS_LATER, "deal-what") };
      /* anything else they write is the thing itself, and Ship keeps hold of it */
      return { turn: { text: "When should I bring it up?", choices: STARTERS_WHEN }, next: begin(STARTERS[1], "remember-when", said) };
    case "know-days": {
      /* the next question follows from their answer, and only they know the answer to it */
      const day = STARTERS_DAYS.findIndex(picked);
      const next = day < 0 ? STARTERS_FIT_OTHER : STARTERS_FITS[day];
      return { turn: { text: `${day < 0 ? "Got it." : `${STARTERS_DAYS[day]} it is.`} ${next.follow}` }, next: { ...state, step: "know-more", fit: next } };
    }
    case "know-more":
      return { turn: { text: `${said}: that I can work with.\n\nWhere do we start?`, choices: fitted }, next: { ...state, step: "know-tasks", subject: said } };
    case "know-tasks": {
      const task = fit.tasks.findIndex(([label]) => picked(label));
      if (task < 0) return askWhere("Noted. I'll work that in and come back with it sorted.");
      const [, result, keep] = fit.tasks[task];
      return { turn: { text: `${result}\n\nWhat next?`, choices: [keep, STARTERS_OTHER_TASK] }, next: { ...state, step: "know-result", round: task } };
    }
    case "know-result": {
      const [, , keep, kept] = fit.tasks[state.round];
      if (picked(keep)) return askWhere(kept);
      if (picked(STARTERS_OTHER_TASK)) return { turn: { text: "Sure. Which one instead?", choices: fitted }, next: { ...state, step: "know-tasks" } };
      return askWhere("Noted. I'll work that in and come back with it sorted.");
    }
    case "weekend-where":
      return picked("Somewhere else") ? { turn: { text: "Which city?" }, next: { ...state, step: "weekend-city" } } : weekendIn(said);
    case "weekend-city":
      return weekendIn(said);
    case "weekend-result": {
      if (picked("Other ideas")) {
        const next: StartersState = { ...state, round: state.round + 1 };
        return { turn: startersWeekend(next), next };
      }
      if (picked("Remind me Friday")) return askWhere("Friday at 18:00 I'll send you the plan, and I'll check the forecast first.");
      const [first] = STARTERS_WEEKEND[state.round % STARTERS_WEEKEND.length][0];
      if (picked("Book the first")) return askWhere(`I'll get the booking for **${first}** ready and hand you the last step to confirm.`);
      return askWhere("Noted. I'll work that in and come back with it sorted.");
    }
    case "deal-what": {
      const next: StartersState = { ...state, step: "deal-result", subject: said };
      return { turn: { progress: `Comparing prices and reviews for ${said}…`, ...startersDeals(next) }, next };
    }
    case "deal-result": {
      if (picked("Other options")) {
        const next: StartersState = { ...state, round: state.round + 1 };
        return { turn: startersDeals(next), next };
      }
      if (picked("Watch the price")) return askWhere("I'll check every morning and tell you the moment it drops.");
      const [first] = STARTERS_DEALS[state.round % STARTERS_DEALS.length][0];
      if (picked("Buy the first")) return askWhere(`I'll get the order for the **${first}** ready and hand you the payment to confirm.`);
      return askWhere("Noted. I'll work that in and come back with it sorted.");
    }
    case "remember-what":
      return { turn: { text: "When should I bring it up?", choices: STARTERS_WHEN }, next: { ...state, step: "remember-when", subject: said } };
    case "remember-when": {
      const when = STARTERS_WHEN.find(picked)?.toLowerCase() ?? said;
      return askWhere(`Got it. I'll bring it up ${when} and keep asking until it's done.`);
    }
    case "messenger": {
      const where = picked("WhatsApp") ? "on WhatsApp" : picked("Telegram") ? "on Telegram" : "here";
      /* two more at most, so the replies still fit a messenger's buttons; getting to know them comes first when they skipped it */
      const remaining = [STARTERS[2], STARTERS_LATER, STARTERS[0], STARTERS[1]].filter((starter) => !state.used.includes(starter)).slice(0, 2);
      if (remaining.length === 0) return { turn: { text: `Done. You'll hear from me ${where}.\n\nTell me anything else whenever you like.` }, next: null };
      return {
        turn: { text: `Done. You'll hear from me ${where}.\n\nWant me to take something else?`, choices: [...remaining, STARTERS_DONE] },
        next: { ...state, step: "more" },
      };
    }
  }
}
/** Where the mock starters sketch stands, or null when none is running. */
let starters: StartersState | null = null;
const LONG_REPLY = [
  "Here is where things stand with the studio backup.",
  "The drive filled up because the build caches from the last three releases were never cleared; together they took about 140 GB. I removed the ones older than a week, which brought free space back to a third of the disk, and the overnight run completed in forty minutes.",
  "Two things would keep this from happening again. A weekly clean of caches older than fourteen days, which I can add as a routine, and a warning when free space drops under a tenth of the disk. Say the word and I will set both up.",
].join("\n\n");

const targets: SysTargetSummary[] = [
  { targetId: "studio", ownerUid: OWNER.uid, ownerUsername: OWNER.username, label: "studio", description: "MacBook Pro", implements: ["fs.*", "shell.*"], platform: "darwin", version: "0.6.0", online: true, lastSeenAt: Date.now() },
  { targetId: "garage-pi", ownerUid: OWNER.uid, ownerUsername: OWNER.username, label: "garage pi", description: "Raspberry Pi", implements: ["fs.*", "shell.*"], platform: "linux", version: "0.5.9", online: false, lastSeenAt: at(2, 22, 10) },
];

const accounts: AccountSummary[] = [
  { uid: OWNER.uid, username: OWNER.username, displayName: "Esteve", relation: "self", runnable: false, capabilities: ["event.*", "notify.rule.*", "r12y.source.update", "sys.ledger.list", "sys.target.list", "proc.list", "r12y.list", "r12y.source.list", "sched.list", "r12y.get", "r12y.update", "sched.add", "sched.update", "conversation.send", "profile.resolve", "profile.get", "profile.update", "contact.list", "approach.create", "approach.list", "contact.preferences.update", "conversation.inbox", "conversation.history", "conversation.view.update", "contact.send", "adapter.list", "sys.link.list", "adapter.pair.info", "adapter.pair.create", "adapter.pair.inspect", "adapter.pair.confirm", "adapter.pair.disconnect", "sys.pair.create", "fs.read", "sys.config.set"] },
  { uid: SHIP.uid, username: SHIP.username, displayName: "Ship", relation: "personal-agent", runnable: true },
];

const responsibilityBase = {
  ownerUid: OWNER.uid, source: { kind: "account" as const, uid: OWNER.uid, username: OWNER.username },
  assignee: { kind: "ship" as const }, priority: "normal" as const, revision: 1,
  createdAtMs: at(1, 9, 0), updatedAtMs: at(0, 8, 0),
};
const approaches: ApproachSummary[] = [];
/* one contact with an unread message, so the chat shows a contact notice with its reply box */
const MARA_CONTACT_ID = "mock-contact-mara";
const MARA_CONVERSATION = "c-mara";
const MARA_DID = "did:plc:maraaaaaaaaaaaaaaaaaaaaa";
const OWN_DID = "did:plc:esteveaaaaaaaaaaaaaaaaaa";
const maraContact: ContactSummary = { id: MARA_CONTACT_ID, ownerUid: OWNER.uid, state: "active", generation: "1", remoteDid: MARA_DID,
  remoteName: "Mara", remoteHandle: "mara.ship.space", conversationId: MARA_CONVERSATION,
  createdAtMs: at(3, 9, 0), updatedAtMs: at(0, 8, 12), lastReceivedAtMs: at(0, 8, 12) };
const maraThread: ConversationMessage[] = [{ id: "mara-1", conversationId: MARA_CONVERSATION, sequence: 1,
  author: { kind: "contact", contactId: MARA_CONTACT_ID, displayName: "Mara" },
  text: "Are we still on for the studio visit on Thursday? I can bring the revised quote.",
  social: { threadId: "mara-thread", reference: { did: MARA_DID, messageId: "mara-1" }, provenance: { kind: "human" } },
  origin: { kind: "federation", contactId: MARA_CONTACT_ID, deliveryId: "mara-delivery-1" }, createdAt: at(0, 8, 12) }];
const maraView = { readThroughSequence: 0, archived: false, revision: 1 };
/* a retry with the same idempotency key replays the first answer, as the Kernel replays its outbox record; the
   in-flight promise is stored before the hash resolves so two overlapping retries cannot both append */
const maraSends = new Map<string, Promise<ContactSendResult>>();

/* Work › connect a place: invitations live for this tab and expire after ten minutes, as the Kernel's do; the
   pairing code itself is built by the browser from the invitation and its own secret, so nothing here needs one */
const PAIRING_TTL_MS = 10 * 60 * 1000;
const pairings = new Map<string, DevicePairing>();
const pairCreateArgs = z.object({ id: z.string(), secret: z.string(), targetId: z.string(), label: z.string(), replace: z.boolean().optional() });
function pairingNow(pairing: DevicePairing): DevicePairing {
  return pairing.state === "pending" && pairing.expiresAt <= Date.now() ? { ...pairing, state: "expired" } : pairing;
}
function maraConversation(): ConversationSummary {
  return { id: MARA_CONVERSATION, kind: "contact", ownerUid: OWNER.uid, title: "Mara", latestSequence: maraThread.length, createdAt: at(3, 9, 0), updatedAt: maraThread.at(-1)!.createdAt };
}
function maraInboxEntry(): ConversationInboxEntry {
  const latest = maraThread.at(-1)!;
  const latestIncoming = [...maraThread].reverse().find((message) => message.author.kind === "contact")?.sequence ?? 0;
  return { conversation: maraConversation(), contactId: MARA_CONTACT_ID, view: { ...maraView }, unread: latestIncoming > maraView.readThroughSequence,
    latestIncomingSequence: latestIncoming, preview: { id: latest.id, sequence: latest.sequence, author: latest.author, createdAt: latest.createdAt, text: latest.text, attachmentCount: 0 } };
}
const responsibilities: ResponsibilityRecord[] = [
  { ...responsibilityBase, id: "mock-notes", title: "Organise the notes from this week", state: "active", assignee: { kind: "process", processId: HELPER.pid }, details: { outcome: "Keep the action items together and archive the older notes." } },
  { ...responsibilityBase, id: "mock-pricing", title: "Follow up on pricing with Mara", state: "waiting", blocker: "Waiting for Mara’s reply", details: { outcome: "Confirm the revised quote before Thursday." } },
  { ...responsibilityBase, id: "mock-backup", title: "Check that the studio backup finishes", state: "open", nextCheckAtMs: Date.now() + 2 * 3_600_000 },
  { ...responsibilityBase, id: "mock-intro", title: "Introduce Lena to Mara", state: "resolved", resolvedAtMs: at(0, 8, 6), resolution: { result: "Lena accepted the introduction." } },
  /* a Kernel-made title with an unbreakable id, the shape that overflowed the inspector on phones */
  { ...responsibilityBase, id: "mock-contact-message", title: "New contact message afc54bf9a9f7d2cd8b046e57f20096b1 for the owner", state: "resolved", resolvedAtMs: at(0, 7, 40), source: { kind: "event" as const, eventType: "federation.message.received", eventId: "contact:613d63df-f6a6-433a-9d18-c0dc189f628a" }, details: { outcome: "Notified twice about Esteve's Meta account requests; awaiting a decision on whether to reply." }, resolution: { result: "Replied on the owner's behalf." } },
];
const scheduleBase = {
  ownerUid: OWNER.uid, creator: { kind: "user" as const, uid: OWNER.uid, username: OWNER.username },
  runAs: { kind: "user" as const, uid: OWNER.uid, username: OWNER.username },
  enabled: true, overlapPolicy: "skip" as const, createdAtMs: at(7, 9, 0), updatedAtMs: at(0, 8, 0),
};
const scheduleState = {
  nextRunAtMs: Date.now() + 8 * 3_600_000, runningAtMs: null, lastRunAtMs: at(0, 8, 0),
  lastStatus: "ok" as const, lastError: null, lastDurationMs: 12_000, runCount: 7,
};
const schedules: ScheduleRecord[] = [
  { ...scheduleBase, id: "mock-briefing", name: "Morning briefing", expression: { kind: "cron", expr: "0 8 * * *", timezone: "Europe/Amsterdam" }, target: { kind: "responsibility", message: "Bring together today’s plans and anything that needs my attention." }, state: scheduleState },
  { ...scheduleBase, id: "mock-backup-routine", name: "Studio backup", expression: { kind: "cron", expr: "0 2 * * *", timezone: "Europe/Amsterdam" }, target: { kind: "responsibility", message: "Check the overnight backup and tell me if it needs attention." }, state: { ...scheduleState, nextRunAtMs: Date.now() + 14 * 3_600_000 } },
  { ...scheduleBase, id: "mock-review", name: "Review the week", enabled: false, expression: { kind: "cron", expr: "0 17 * * 5", timezone: "Europe/Amsterdam" }, target: { kind: "responsibility", message: "Review this week’s notes and bring forward the unfinished items." }, state: { ...scheduleState, nextRunAtMs: null } },
];

/* ---------- the scripted runs: what Ship does, step by step ---------- */

type Step = {
  /** What Ship says to itself before the call; shown folded under the receipt. Empty when it goes straight to the tool. */
  think: string;
  /** Hidden reasoning, a thinking block on the note record. */
  thought: string;
  place: "studio" | "gsv";
  tool: "Shell" | "Read" | "Write" | "Search" | "mail.send" | "approach.create";
  syscall: "shell.exec" | "fs.read" | "fs.write" | "fs.search" | "mail.send" | "atproto.write" | "approach.create";
  args: JsonObject;
  purpose?: string;
  /** How long the tool runs, before a little jitter. */
  ms: number;
  output: JsonValue;
  /** When set the call fails with this message; the output is what the tool reported. */
  failure?: string;
};

const MARA_NOTES = "# Mara\n\n- Deck for Thursday (reminder Wednesday evening)\n- Intro to Lena\n- Follow up on pricing\n";
const PRICING_NOTES = "# Pricing call with Mara\n\nThree options for the studio licence, as Mara described them.\n\n| Option | Monthly | Annual | Includes |\n| --- | ---: | ---: | --- |\n| Studio | €29 | €290 | 10 seats, email and chat support |\n| Agency | €79 | €790 | 50 seats, a named contact |\n| Agency plus | €119 | €1,190 | 50 seats, a named contact, onboarding sessions |\n\nShe can hold the annual price until the end of the month.\n";
const NOTES = "# Backups\n\nStudio drive: /Volumes/Studio, 1.8 TB.\nNightly rsync to /Volumes/Backups at 02:00 (launchd).\nKeep 30 days; caches under Library/Caches/Builds are not backed up.\n\nFailing since Monday: drive at 95%, rsync exits before finishing.\n";

const BACKUP_SCRIPT = `#!/bin/zsh
# Nightly studio backup, run by launchd at 02:00 (com.esteve.studio-backup).
set -euo pipefail

SOURCE="/Volumes/Studio/"
DEST="/Volumes/Backups/studio"
LOG="$HOME/notes/sync.log"
KEEP_DAYS=30

log() { print -r -- "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*" >> "$LOG"; }

if [[ ! -d "$DEST" ]]; then
  log "backup: $DEST is not mounted, skipping"
  exit 1
fi

log "backup: starting"
rsync -a --delete --stats \\
  --exclude "Library/Caches/Builds" \\
  --exclude "node_modules" \\
  --exclude "*.tmp" \\
  "$SOURCE" "$DEST/current/" 2>&1 | sed "s/^/rsync: /" >> "$LOG"

find "$DEST/snapshots" -maxdepth 1 -mtime +"$KEEP_DAYS" -exec rm -rf {} +
log "backup: finished"
`;

/** Thirty nights of the studio backup, twenty lines each: clean, then failing from the 27th, clean again on the 2nd. */
function syncLog(): string {
  let seed = 7;
  const next = (span: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % span; };
  const folders = ["Projects", "Clients", "Photos", "Audio", "Archive", "Fonts", "Renders", "Documents"];
  const lines: string[] = [];
  for (let night = 0; night < 30; night++) {
    const date = new Date(Date.UTC(2026, 9, 4 + night, 2, 0, 0));
    const failing = date.getUTCMonth() === 9 && date.getUTCDate() >= 27 || date.getUTCMonth() === 10 && date.getUTCDate() === 1;
    let second = 0;
    const line = (text: string) => {
      second += 20 + next(90);
      lines.push(`${new Date(date.getTime() + second * 1000).toISOString().replace(".000", "")} ${text}`);
    };
    line("backup: starting");
    line("rsync: building file list");
    for (let index = 0; index < 14; index++) {
      const folder = folders[next(folders.length)];
      const files = 40 + next(1600);
      line(`rsync: sent ${files.toLocaleString("en-US")} files from ${folder} (${(files * (0.4 + next(30) / 10)).toFixed(1)} MB)`);
    }
    line("rsync: skipped Library/Caches/Builds (excluded)");
    if (failing) {
      line("rsync: write failed on /Volumes/Backups/studio/current/Renders: No space left on device (28)");
      line("rsync error: error in file IO (code 11) at receiver.c(381) [receiver=3.2.7]");
      line(`backup: stopped after ${Math.round(second / 60)} minutes, drive at ${94 + next(2)}%`);
    } else {
      line(`rsync: total transferred ${(1 + next(40) / 4).toFixed(1)} GB, speedup ${(20 + next(200) / 10).toFixed(1)}`);
      const removed = 1 + next(2);
      line(`find: removed ${removed} snapshot${removed === 1 ? "" : "s"} older than 30 days`);
      line(`backup: finished in ${Math.round(second / 60)} minutes, drive at ${night < 23 ? 88 + next(5) : 81}%`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** A 96 by 24 picture of the studio drive's fill, 95% used. */
const DRIVE_PNG = "iVBORw0KGgoAAAANSUhEUgAAAGAAAAAYCAIAAACKi2/DAAAAWklEQVR42u3ZoRWAIABFUQYjGBnBCYyuwJYEkpEtsJo4oNF7zpvgxv9D3JIGBQRTQO3cVer1DNAKUM+HAAECBAgQIECAAAECBAgQIECAfgRkLbMofgOSV+NlN/UT9JvUe4xOAAAAAElFTkSuQmCC";
/** 1.2 MB, the way the gateway rounds it when it refuses to read the PDF as text. */
const STUDIO_PDF_SIZE = 1_258_291;

/** A one-page PDF padded after its end marker to the size the listing reports. */
function studioPdf(): Uint8Array {
  const pdf = "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n";
  const bytes = new Uint8Array(STUDIO_PDF_SIZE).fill(0x20);
  bytes.set(new TextEncoder().encode(pdf));
  return bytes;
}

/** A fixture file: its type and a way to its bytes. */
type MockFile = { contentType: string; bytes: () => Uint8Array };

/** What each fixture file holds; anything else under a path reads as the backup notes. */
function mockFile(path: string): MockFile {
  const text = (content: string, contentType = "text/markdown"): MockFile => ({ contentType, bytes: () => new TextEncoder().encode(content) });
  switch (path) {
    case "/home/esteve/notes/mara.md": return text(MARA_NOTES);
    case "/home/esteve/notes/calls/mara-pricing.md": return text(PRICING_NOTES);
    case "/home/esteve/notes/backup.sh": return text(BACKUP_SCRIPT, "text/x-shellscript");
    case "/home/esteve/notes/sync.log": return text(syncLog(), "text/plain");
    case "/home/esteve/notes/drive.png": return { contentType: "image/png", bytes: () => Uint8Array.from(atob(DRIVE_PNG), (char) => char.charCodeAt(0)) };
    case "/home/esteve/notes/studio.pdf": return { contentType: "application/pdf", bytes: studioPdf };
    default: return text(NOTES);
  }
}

/** A text read the way the gateway answers one: lines from `offset`, at most `limit`, within `maxBytes`. */
function readTextLines(content: string, offset = 0, limit?: number, maxBytes?: number) {
  // a closing newline ends the last line rather than starting another, as the preview counts them
  const all = (content.endsWith("\n") ? content.slice(0, -1) : content).split("\n");
  const requested = all.slice(offset, limit === undefined ? undefined : offset + limit);
  const encoder = new TextEncoder();
  const selected: string[] = [];
  let used = 0;
  let partial = false;
  for (const line of requested) {
    const bytes = encoder.encode(line);
    const separator = selected.length === 0 ? 0 : 1;
    if (maxBytes === undefined || used + separator + bytes.byteLength <= maxBytes) {
      selected.push(line);
      used += separator + bytes.byteLength;
      continue;
    }
    if (selected.length === 0) {
      selected.push(new TextDecoder().decode(bytes.subarray(0, maxBytes)).replace(/�$/, ""));
      partial = true;
    }
    break;
  }
  const truncated = partial || offset + selected.length < all.length;
  const text = selected.join("\n") + (truncated || !content.endsWith("\n") ? "" : "\n");
  return { text, lines: selected.length, truncated, nextOffset: truncated && !partial && selected.length > 0 ? offset + selected.length : undefined };
}

const DF = "Filesystem      Size   Used  Avail Capacity  Mounted on\n/dev/disk4s1   1.8Ti  1.7Ti   96Gi    95%    /Volumes/Studio";
const RSYNC_STATS = "Number of files: 48,211 (reg: 44,930, dir: 3,281)\nNumber of created files: 2,140\nNumber of regular files transferred: 2,140\nTotal file size: 1,412,377,190,144 bytes\nTotal transferred file size: 38,116,482,048 bytes\n\nsent 2,893,114 bytes  received 12,406 bytes  1,163,808.00 bytes/sec\ntotal size is 1,412,377,190,144  speedup is 486,150.03 (DRY RUN)";
const RSYNC_MISSING = "rsync: [sender] link_stat \"/Volumes/Studio/Projects\" failed: No such file or directory (2)\nrsync error: some files/attrs were not transferred (see previous errors) (code 23) at main.c(1338) [sender=3.2.7]";

function shell(command: string, output: string, exitCode = 0): JsonValue {
  return { status: "completed", output, exitCode, ok: true, stdout: exitCode === 0 ? output : "", stderr: exitCode === 0 ? "" : output, pid: 40_000 + Math.floor(Math.random() * 999), command };
}

const RUN: Step[] = [
  { think: "The backup complaint mentions the drive; check how full it is first.", thought: "df on the studio volume tells me whether space is the problem before I read anything.", purpose: "check how much free space is left on the studio drive", place: "studio", tool: "Shell", syscall: "shell.exec", args: { command: "df -h /Volumes/Studio", target: "studio" }, ms: 1600, output: shell("df -h /Volumes/Studio", DF) },
  { think: "Your notes describe the backup layout; read them before touching anything.", thought: "The notes say where the nightly sync writes and what is excluded.", purpose: "read your notes about the nightly backup", place: "gsv", tool: "Read", syscall: "fs.read", args: { path: "/home/esteve/notes/backups.md" }, ms: 1100, output: { ok: true, path: "/home/esteve/notes/backups.md", kind: "text", contentType: "text/markdown", lines: 8, size: NOTES.length, content: NOTES } },
  { think: "A dry run of the sync shows what the next real run would move.", thought: "Dry-run with --stats to size the pending transfer without writing.", purpose: "estimate the next backup without copying any files", place: "studio", tool: "Shell", syscall: "shell.exec", args: { command: "rsync -a --dry-run --stats /Volumes/Studio/Work/ /Volumes/Backups/Work/", target: "studio" }, ms: 3100, output: shell("rsync -a --dry-run --stats /Volumes/Studio/Work/ /Volumes/Backups/Work/", RSYNC_STATS) },
];
const RUN_REPLY = [
  "The studio drive is the problem: /Volumes/Studio is at 95%, with 96 GB free of 1.8 TB, which is why the nightly sync has been dying before it finishes.",
  "Your backup notes say the nightly rsync goes to /Volumes/Backups at 02:00 and keeps 30 days, with the build caches deliberately left out. A dry run of the sync shows 2,140 files waiting to move, about 38 GB, so the backup itself is healthy; it just has nowhere to breathe.",
  "The build caches under Library/Caches/Builds are the usual culprit and are not backed up anyway. I can clear the ones older than a week tonight, which should free well over 100 GB, and add a weekly clean so this does not come back. Say the word.",
].join("\n\n");

const RUN_LONG: Step[] = [
  RUN[0],
  { ...RUN[1], think: "" },
  { think: "See what the last backups looked like before deciding anything.", thought: "Newest first; the dates show when it stopped landing.", purpose: "check when the last successful backups finished", place: "studio", tool: "Shell", syscall: "shell.exec", args: { command: "ls -lt /Volumes/Backups | head -5", target: "studio" }, ms: 1200, output: shell("ls -lt /Volumes/Backups | head -5", "total 0\ndrwxr-xr-x  14 esteve  staff  448 Sep 12 02:41 Work\ndrwxr-xr-x   9 esteve  staff  288 Sep 12 02:03 Photos\ndrwxr-xr-x   6 esteve  staff  192 Sep 11 02:12 Music\ndrwxr-xr-x   3 esteve  staff   96 Sep  9 02:00 Archive") },
  { think: "", thought: "Any other note about rsync exclusions.", purpose: "find your notes about backup exclusions", place: "gsv", tool: "Search", syscall: "fs.search", args: { query: "rsync", path: "/home/esteve/notes" }, ms: 1000, output: { ok: true, matches: [{ path: "/home/esteve/notes/backups.md", line: 4, content: "Nightly rsync to /Volumes/Backups at 02:00 (launchd)." }, { path: "/home/esteve/notes/backups.md", line: 7, content: "Failing since Monday: drive at 95%, rsync exits before finishing." }, { path: "/home/esteve/notes/studio-setup.md", line: 22, content: "rsync excludes: Library/Caches, node_modules, *.tmp" }], count: 3 } },
  { think: "Dry-run the sync to size what is pending.", thought: "Same flags as the nightly job.", purpose: "estimate the pending backup for your projects", place: "studio", tool: "Shell", syscall: "shell.exec", args: { command: "rsync -a --dry-run --stats /Volumes/Studio/Projects/ /Volumes/Backups/Projects/", target: "studio" }, ms: 1300, output: shell("rsync -a --dry-run --stats /Volumes/Studio/Projects/ /Volumes/Backups/Projects/", RSYNC_MISSING, 23), failure: "shell.exec exited with code 23" },
  { think: "The projects live under Work, not Projects. Again with the right path.", thought: "The ls above showed Work; Projects was the old name.", purpose: "retry the backup estimate using the current Work folder", place: "studio", tool: "Shell", syscall: "shell.exec", args: { command: "rsync -a --dry-run --stats /Volumes/Studio/Work/ /Volumes/Backups/Work/", target: "studio" }, ms: 3400, output: shell("rsync -a --dry-run --stats /Volumes/Studio/Work/ /Volumes/Backups/Work/", RSYNC_STATS) },
  { think: "", thought: "How much the caches take.", purpose: "measure how much space the build caches use", place: "studio", tool: "Shell", syscall: "shell.exec", args: { command: "du -sh /Volumes/Studio/Library/Caches/Builds", target: "studio" }, ms: 1500, output: shell("du -sh /Volumes/Studio/Library/Caches/Builds", "141G\t/Volumes/Studio/Library/Caches/Builds") },
  { think: "Note what I found so next time is faster.", thought: "Append today's numbers to the backup notes.", purpose: "save these findings in your backup notes", place: "gsv", tool: "Write", syscall: "fs.write", args: { path: "/home/esteve/notes/backups.md", content: `${NOTES}\n## 16 Sep\n\nDrive 95% (96 GB free). Pending sync 2,140 files / 38 GB. Build caches 141 GB, not backed up.\n` }, ms: 800, output: { ok: true, path: "/home/esteve/notes/backups.md", size: 812 } },
  { think: "", thought: "Whether a routine already covers cache cleaning.", purpose: "check whether you already have a cache-cleaning routine", place: "gsv", tool: "Read", syscall: "fs.read", args: { path: "/home/esteve/notes/routines.md" }, ms: 900, output: { ok: true, path: "/home/esteve/notes/routines.md", kind: "text", contentType: "text/markdown", lines: 5, size: 188, content: "# Routines\n\n- Monday 08:00: week plan\n- Daily 02:00: studio backup (launchd on studio)\n- Friday 17:00: inbox sweep\n" } },
];
const RUN_LONG_REPLY = [
  "The backup is failing for a simple reason: /Volumes/Studio is at 95%, with 96 GB free, and the build caches alone take 141 GB that the backup never copies.",
  "The nightly sync itself is fine. The last complete runs landed on the 12th, the exclusions in your notes still match the job, and a dry run of Work shows 2,140 files, about 38 GB, waiting to move. My first dry run pointed at the old Projects path and failed; Work is the current name, and I have written today's numbers into backups.md.",
  "There is no routine for cache cleaning yet. I can clear caches older than a week tonight and add a weekly clean next to the backup entry, which should keep the drive under 80%. Say the word.",
].join("\n\n");

/** The picture a mock publish carries; small enough to arrive in one frame. */
const PUBLISHED_PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 160"><rect width="240" height="160" fill="#1d2b3a"/><circle cx="182" cy="44" r="18" fill="#ffd24d"/><path d="M0 160 72 70l46 54 34-38 88 74Z" fill="#7a8fa6"/></svg>';
const PUBLISHED_PICTURE_CID = "bafkreimockpicture";

const GRANOLA_COMMAND = "pgrep -fl Granola 2>/dev/null; echo \"---\"; osascript -e 'tell application \"System Events\" to tell process \"Granola\" to get name of every window' 2>&1 | head -5";

function approvalFor(trigger: string): ApprovalScenario | null {
  if (trigger === "/approve" || trigger === "/approve-old") {
    const step: Step = {
      think: "", thought: "Ask before inspecting the windows on your Mac.", place: "studio", tool: "Shell", syscall: "shell.exec",
      args: { input: GRANOLA_COMMAND, target: "studio" },
      ms: 900, output: shell(GRANOLA_COMMAND, '48213 Granola\n---\nWeekly sync, Untitled note'),
    };
    if (trigger === "/approve") step.purpose = "check whether Granola is running and list its windows";
    return {
      step,
      approved: 'Granola is running (pid 48213) with two windows open: "Weekly sync" and "Untitled note".',
      denied: "Okay, I left Granola alone.",
    };
  }
  if (trigger === "/approve-mail") {
    return {
      step: {
        think: "", thought: "Ask before sending the follow-up.", place: "gsv", tool: "mail.send", syscall: "mail.send",
        purpose: "email Mike to follow up on the contract",
        args: { to: "mike@example.com", subject: "Contract follow-up", text: "Hi Mike, checking in on the contract we discussed. Let me know if you need anything from me." },
        ms: 900, output: { ok: true, messageId: "mock-mail-1" },
      },
      approved: "Sent Mike the contract follow-up.", denied: "Not sent. The draft is still here if you want to change it.",
    };
  }
  if (trigger === "/approve-publish") {
    const record = {
      $type: "com.example.note", text: "Back from the coast. The light at six was something else.",
      picture: { $type: "blob", ref: { $link: PUBLISHED_PICTURE_CID }, mimeType: "image/svg+xml", size: PUBLISHED_PICTURE.length },
    };
    return {
      step: {
        think: "", thought: "Ask before publishing the note publicly.", place: "gsv", tool: "Shell", syscall: "atproto.write",
        purpose: "publish your trip photo with a short note",
        args: { handle: "esteve", address: "esteve.ship.space", writes: [{ action: "create", collection: "com.example.note", record }] },
        ms: 900, output: { commit: { cid: "bafymockcommit", rev: "3mockrev" }, results: [{ uri: "at://did:plc:mock/com.example.note/3mockrev", cid: "bafymockrecord" }] },
      },
      approved: "Published your note with the photo.", denied: "Not published. Nothing went to the open network.",
    };
  }
  if (trigger === "/approve-request" || trigger === "/approve-request-old") {
    // The Kernel asks about a message request itself, so the request carries the syscall as its tool.
    const step: Step = {
      think: "", thought: "Ask before reaching someone who is not a contact yet.", place: "gsv", tool: "approach.create", syscall: "approach.create",
      args: {
        recipient: "maya.ship.space", did: "did:plc:mockmaya", profileCid: "bafymockprofile", displayName: "Esteve",
        text: "Hi Maya, this is Esteve's Ship. Esteve would like to stay in touch here.", idempotencyKey: "mock-request-1", shipHandlesMessages: false,
      },
      ms: 700, output: { ok: true },
    };
    if (trigger === "/approve-request") step.purpose = "send Maya the message request you asked for";
    return { step, approved: "Sent Maya a message request. She decides whether to accept.", denied: "Okay, I didn't send it." };
  }
  if (trigger === "/approve-file") {
    const path = "/Users/esteve/Notes/granola-windows.md";
    const content = "# Granola windows\n\n- Weekly sync\n- Untitled note\n";
    return {
      step: {
        think: "", thought: "Ask before saving the window list.", place: "studio", tool: "Write", syscall: "fs.write",
        purpose: "save the Granola window list in your notes", args: { path, content, target: "studio" },
        ms: 700, output: { ok: true, path, size: content.length },
      },
      approved: "Saved the window list in your Notes folder.", denied: "Okay, I left your notes unchanged.",
    };
  }
  return null;
}

/* ---------- the world the fixtures live in ---------- */

type OpenStep = { step: Step; callId: string; executionId: string; startedAt: number; seq: number };
type ApprovalScenario = { step: Step; approved: string; denied: string };
type PendingApproval = ApprovalScenario & { request: ProcHilRequest };
/** The Kernel's welcome wake has no question: that run was started by a responsibility, not a message. */
type OpenRun = { runId: string; question: ConversationMessage | null; open: OpenStep | null; approval: PendingApproval | null; superseded: boolean };
type Revised = { revision: number; record: ProcHistoryRecord };
type World = {
  messages: ConversationMessage[]; sequence: number;
  records: Revised[]; revision: number; messageId: number; recordId: number;
  ledger: SysLedgerLine[];
  /** The last context the Process announced and its monotonic revision; history reads return it, as the gateway's do. */
  context: ProcContextState | null; contextRevision: number;
  run: OpenRun | null; connections: number; sockets: Set<MockSocket>;
};
const responsibilitySources: ResponsibilitySourcePolicy[] = [
  { id: "interaction.response", name: "Conversation replies", description: "", control: "required", enabled: true, defaultEnabled: true },
  { id: "process.delegation", name: "Delegated work", description: "", control: "required", enabled: true, defaultEnabled: true },
  { id: "schedule.due", name: "Scheduled responsibilities", description: "", control: "required", enabled: true, defaultEnabled: true },
  { id: "memory.review", name: "Personal memory", description: "", control: "configurable", enabled: true, defaultEnabled: true },
  { id: "mail.received", name: "Incoming mail", description: "", control: "configurable", enabled: true, defaultEnabled: true },
  { id: "machine.added", name: "New machines", description: "", control: "configurable", enabled: true, defaultEnabled: true },
  { id: "adapter.connected", name: "Connected adapters", description: "", control: "configurable", enabled: true, defaultEnabled: true },
  { id: "adapter.auth_required", name: "Adapter authentication", description: "", control: "configurable", enabled: true, defaultEnabled: true },
];
const mockRule = (kind: NoticeRule["kind"], contact: boolean): NoticeRule => contact
  ? { kind, notify: "messenger", ship: "context", defaultNotify: "messenger", defaultShip: "context", shipChoices: ["none", "context"] }
  : { kind, notify: "none", ship: "wake", defaultNotify: "none", defaultShip: "wake", shipChoices: ["none", "context", "wake"] };
let noticeRules: NoticeRule[] = [
  mockRule("contact.request", true), mockRule("contact.message", true),
  mockRule("mail.received", false), mockRule("machine.added", false), mockRule("adapter.connected", false), mockRule("adapter.auth_required", false),
];
const world: World = { messages: [], sequence: 0, records: [], revision: 1, messageId: 0, recordId: 0, ledger: [], context: null, contextRevision: 0, run: null, connections: 0, sockets: new Set() };
const fresh = freshRequested();
/** A fresh setup space waits for setup, once per tab. */
const settingUp = () => freshSetup(fresh) && window.sessionStorage.getItem(SET_UP_FLAG) === null;
/** `?fresh=signup-error` fails its first setup, so the retry can be seen. */
let setupFailures = fresh === "signup-error" ? 1 : 0;
/* Telegram starts linked so Settings › Messengers shows a connected messenger beside the unlinked ones. */
let messengerLinks: { adapter: string; accountId: string; actorId: string; uid: number; createdAt: number; linkedByUid: number; actorName?: string; actorHandle?: string; linkedAt?: number }[] = fresh ? [] : [
  { adapter: "telegram", accountId: "mock-telegram", actorId: "351913787780", uid: OWNER.uid, createdAt: at(3, 10, 0), linkedByUid: OWNER.uid },
];
let streamSeq = 0;

function record(who: "you" | "ship", text: string, createdAt: number, runId: string, choices?: string[]): ConversationMessage {
  const sequence = ++world.sequence;
  const message: ConversationMessage = {
    id: `m-${sequence}`,
    conversationId: SHIP_CONVERSATION,
    sequence,
    author: who === "you" ? { kind: "user", uid: OWNER.uid } : { kind: "process", pid: SHIP.pid, uid: SHIP.uid },
    text,
    ...(choices?.length ? { choices } : undefined),
    origin: who === "you" ? { kind: "client", clientId: "gsv-ui", platform: "browser" } : { kind: "process", pid: SHIP.pid, runId },
    ...(who === "ship" ? { processId: SHIP.pid, runId } : undefined),
    createdAt,
  };
  world.messages.push(message);
  return message;
}
if (!fresh) for (const [who, createdAt, text] of LINES) record(who, text, createdAt, `run-${world.sequence + 1}`);

/** The Kernel's ledger behind the seeded replies: Ship's purposes on most calls, one older call without, so Work shows both. */
const LEDGER: [runId: string, timestamp: number, target: string, call: string, args: JsonObject, purpose: string | null][] = [
  ["run-1", at(1, 9, 12), "gsv", "fs.search", { query: "Mara", path: "/home/esteve/notes" }, "find the notes from yesterday's call with Mara"],
  ["run-1", at(1, 9, 12), "gsv", "codemode.exec", { code: "const notes = await fs.read(\"/home/esteve/notes/calls/mara-0915.md\");\nconst items = notes.content.split(\"\\n\").filter((line) => line.startsWith(\"- [ ]\"));\nreturn items;" }, "pull the action items out of the Mara call notes"],
  ["run-1", at(1, 9, 13), "gsv", "fs.write", { path: "/home/esteve/notes/mara.md", content: "# Mara\n\n- [ ] Deck for Thursday\n- [ ] Intro to Lena\n- [ ] Follow up on pricing\n" }, "save the three action items in your notes under Mara"],
  ["run-1", at(1, 9, 13), "gsv", "sched.add", { name: "deck for Thursday" }, "remind you about the deck on Wednesday evening"],
  ["run-3", at(0, 8, 5), "studio", "shell.exec", { input: "tail -5 /var/log/studio-backup.log", target: "studio" }, null],
];
if (!fresh) world.ledger = LEDGER.map(([runId, timestamp, target, call, args, purpose], index) => ({
  seq: index + 1, timestamp, principalKind: "process", uid: SHIP.uid, pid: SHIP.pid, runId, target, call,
  args: JSON.stringify(args), purpose, outcome: "ok", error: null, durationMs: 900, tokens: null, costNanoUsd: null,
}));

/** One history group: the records share a messageId and land in one revision, the way a Process appends them. */
function appendGroup(runId: string, data: ProcHistoryRecordData[], metadata?: ProcMessageMetadata): number {
  const messageId = ++world.messageId;
  const revision = ++world.revision;
  const createdAt = Date.now();
  data.forEach((entry, index) => {
    const base = { id: ++world.recordId, messageId, index, generation: 1, runId, createdAt, source: "typed" as const, ...(metadata ? { metadata } : undefined) };
    world.records.push({ revision, record: { ...base, ...entry } });
  });
  return messageId;
}

function processes(): ProcListEntry[] {
  return [
    { pid: SHIP.pid, uid: OWNER.uid, username: SHIP.username, interactive: true, personal: true, parentPid: null, state: world.run ? (world.run.approval ? "waiting_hil" : world.run.open ? "waiting_tool" : "running") : "idle", activeRunId: world.run?.runId ?? null, queuedCount: 0, lastActiveAt: world.messages.at(-1)?.createdAt ?? null, label: "ship", createdAt: at(6, 10, 0), cwd: SHIP.home },
    { pid: HELPER.pid, uid: OWNER.uid, username: SHIP.username, interactive: false, personal: false, parentPid: SHIP.pid, state: "running", activeRunId: "run-helper", queuedCount: 0, lastActiveAt: Date.now() - 40_000, label: HELPER.label, createdAt: at(0, 7, 58), cwd: SHIP.home },
  ];
}

function conversation(pid: string): ConversationSummary {
  const ship = pid === SHIP.pid;
  return { id: ship ? SHIP_CONVERSATION : `c-${pid}`, kind: "ship", ownerUid: OWNER.uid, title: ship ? null : HELPER.label, handlerPid: pid, latestSequence: ship ? world.sequence : 0, createdAt: at(6, 10, 0), updatedAt: Date.now() };
}

/** A tail snapshot, or the groups changed since a cursor; either way the head cursor is the current revision. */
function history(pid: string, since: string | undefined): ProcHistoryRecordsResult {
  const from = since ? Number(/^mock:(\d+)$/.exec(since)?.[1] ?? 0) : 0;
  const records = pid === SHIP.pid ? world.records.filter((entry) => entry.revision > from).map((entry) => entry.record) : [];
  return {
    ok: true, pid, format: 2, records, messages: [], messageCount: pid === SHIP.pid ? world.messageId : 0,
    hasMoreBefore: false, hasMoreAfter: false, activeRunId: pid === SHIP.pid ? world.run?.runId ?? null : null,
    pendingHil: pid === SHIP.pid ? world.run?.approval?.request ?? null : null, context: pid === SHIP.pid ? world.context : null, contextRevision: world.context?.revision ?? 0,
    historyRevision: world.revision, historyGeneration: 1, historyResetRevision: 0, reset: false, hasMore: false, cursor: `mock:${world.revision}`,
  };
}

function connectResult(protocol: number): ConnectResult {
  const connection = `mock-${++world.connections}`;
  return {
    protocol,
    server: { version: "0.6.0", release: "mock", connectionId: connection },
    peer: {
      id: "gsv-ui", sessionId: connection,
      principal: { kind: "human", account: { uid: OWNER.uid, gid: OWNER.uid, gids: [OWNER.uid], username: OWNER.username, home: OWNER.home, cwd: OWNER.home } },
      grant: { calls: ["*"], signals: ["*"], implements: [] },
    },
  };
}

/* ---------- the signals, in the gateway's order ---------- */

function broadcast<T>(signal: string, payload: T): void {
  for (const socket of world.sockets) socket.deliver({ type: "sig", signal, payload });
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => { window.setTimeout(resolve, ms); });
}

/** Realistic timing: the given duration, give or take a fifth. */
function jitter(ms: number): number {
  return Math.round(ms * (0.8 + Math.random() * 0.4));
}

type ShipRuntime = { state: "running" | "waiting_tool" | "waiting_hil" | "idle"; activeRunId: string | null; queuedCount: number; lastActiveAt: number };
/** The Kernel's registry patch, as notifyProcessChanged sends it: no history fields, so only process lists move. */
function announce(state: ShipRuntime["state"], runId: string | null): void {
  const runtime: ShipRuntime = { state, activeRunId: runId, queuedCount: 0, lastActiveAt: Date.now() };
  broadcast("proc.changed", { pid: SHIP.pid, changes: ["state"], runtime });
}

/** The Process's own proc.changed, which always carries the history revision so clients read the delta. */
function changed(changes: string[], payload: JsonObject): void {
  broadcast("proc.changed", { pid: SHIP.pid, changes, queuedCount: 0, timestamp: Date.now(), ...payload, historyRevision: world.revision, historyGeneration: 1, historyResetRevision: 0 });
}

function contextState(run: OpenRun): ProcContextState {
  const inputTokens = 14_200 + world.messageId * 310;
  world.context = {
    revision: ++world.contextRevision, runId: run.runId, messageCount: world.messageId, lastMessageId: world.messageId,
    provider: MODEL.provider, model: MODEL.model, reasoning: "medium",
    contextWindowTokens: 200_000, maxOutputTokens: 8_192,
    estimatedInputTokens: inputTokens, inputTokens, confirmedInputTokens: inputTokens,
    estimatedTrailingInputTokens: 0, inputBudgetTokens: 200_000 - 8_192, remainingInputTokens: 200_000 - 8_192 - inputTokens,
    availableInputTokens: 200_000 - inputTokens, pressure: inputTokens / 200_000, level: "ok", source: "estimate", updatedAt: Date.now(),
  };
  return world.context;
}

type AssistantContent = AiTextContent | AiThinkingContent | AiToolCall;
type Partial = { role: "assistant"; content: AssistantContent[]; stopReason: "pending" };
function partial(content: AssistantContent[]): Partial {
  return { role: "assistant", content, stopReason: "pending" };
}

function stream(run: OpenRun, event: JsonObject): void {
  broadcast("proc.run.stream", { pid: SHIP.pid, runId: run.runId, seq: ++streamSeq, event, timestamp: Date.now() });
}

function live(run: OpenRun): boolean {
  return world.run === run && !run.superseded;
}

function startRun(question: ConversationMessage): OpenRun {
  const run: OpenRun = { runId: `run-${question.sequence}`, question, open: null, approval: null, superseded: false };
  world.run = run;
  announce("running", run.runId);
  broadcast("proc.run.started", { pid: SHIP.pid, runId: run.runId, reason: "message", queuedCount: 0, timestamp: Date.now() });
  appendGroup(run.runId, [{ kind: "message", payload: { direction: "in", text: question.text, media: [], origin: { kind: "conversation", provenance: { source: "conversation" } }, conversationId: SHIP_CONVERSATION, conversationMessageId: question.id } }]);
  changed(["context"], { context: contextState(run) });
  return run;
}

const thinkingBlock = z.object({ thinking: z.string() });
const textBlock = z.object({ text: z.string() });

/** One generation tick that ends in a tool call: the model streams, its output is announced, the note and call are recorded. */
async function think(run: OpenRun, step: Step, callId: string): Promise<void> {
  const args: JsonObject = {};
  if (step.purpose) args.purpose = step.purpose;
  Object.assign(args, step.args);
  const call: AiToolCall = { type: "toolCall", id: callId, name: step.tool, arguments: args };
  const content: AssistantContent[] = [{ type: "thinking", thinking: "" }];
  stream(run, { type: "thinking_start", contentIndex: 0, partial: partial(content) });
  for (const piece of step.thought.split(/(?<=[,.;] )/)) {
    await wait(jitter(140));
    if (!live(run)) return;
    content[0] = { type: "thinking", thinking: `${thinkingBlock.parse(content[0]).thinking}${piece}` };
    stream(run, { type: "thinking_delta", contentIndex: 0, delta: piece, partial: partial(content) });
  }
  stream(run, { type: "thinking_end", contentIndex: 0, content: step.thought, partial: partial(content) });
  if (step.think) {
    content.push({ type: "text", text: "" });
    stream(run, { type: "text_start", contentIndex: 1, partial: partial(content) });
    for (const piece of step.think.split(/(?<=\s)/)) {
      await wait(jitter(35));
      if (!live(run)) return;
      content[1] = { type: "text", text: `${textBlock.parse(content[1]).text}${piece}` };
      stream(run, { type: "text_delta", contentIndex: 1, delta: piece, partial: partial(content) });
    }
    stream(run, { type: "text_end", contentIndex: 1, content: step.think, partial: partial(content) });
  }
  const index = content.length;
  content.push({ type: "toolCall", id: callId, name: step.tool, arguments: {} });
  stream(run, { type: "toolcall_start", contentIndex: index, partial: partial(content) });
  await wait(jitter(260));
  if (!live(run)) return;
  content[index] = call;
  stream(run, { type: "toolcall_delta", contentIndex: index, delta: JSON.stringify(call.arguments), partial: partial(content) });
  stream(run, { type: "toolcall_end", contentIndex: index, toolCall: call, partial: partial(content) });
  stream(run, { type: "done", reason: "toolUse", message: { ...partial(content), stopReason: "toolUse" } });
  if (step.think) broadcast("proc.run.output", { text: step.think, thinking: [step.thought], pid: SHIP.pid, runId: run.runId });
  const callRecord: Extract<ProcHistoryRecordData, { kind: "call" }> = {
    kind: "call", payload: { callId, tool: step.tool, syscall: step.syscall, args: step.args, target: step.place, runId: run.runId },
  };
  if (step.purpose) callRecord.payload.purpose = step.purpose;
  appendGroup(run.runId, [
    { kind: "note", payload: { text: step.think, thinking: [{ type: "thinking", thinking: step.thought }] } },
    callRecord,
  ], { provider: MODEL });
  changed(["context"], { context: contextState(run) });
}

/** The Kernel's ledger row for a call: open at dispatch, then the same seq closed with its outcome. */
function ledgerLine(open: OpenStep, runId: string, outcome: SysLedgerLine["outcome"], error: string | null): SysLedgerLine {
  const existing = world.ledger.findIndex((line) => line.runId === runId && line.args === JSON.stringify(open.step.args) && line.outcome === null);
  const seq = existing >= 0 ? existing + 1 : world.ledger.length + 1;
  const line: SysLedgerLine = {
    seq, timestamp: open.startedAt, principalKind: "process", uid: SHIP.uid, pid: SHIP.pid, runId,
    target: open.step.place, call: open.step.syscall, args: JSON.stringify(open.step.args), outcome, error,
    purpose: open.step.purpose ?? null,
    durationMs: outcome === null ? null : Date.now() - open.startedAt, tokens: null, costNanoUsd: null,
  };
  world.ledger[seq - 1] = line;
  return line;
}

/** The tool starts: the Process announces it (no target; that is on the call record), the Kernel notes the wait, the ledger opens a row. */
function startTool(run: OpenRun, step: Step, callId: string): void {
  const open: OpenStep = { step, callId, executionId: `exec-${callId}`, startedAt: Date.now(), seq: 0 };
  run.open = open;
  broadcast("proc.run.tool.started", { name: step.tool, syscall: step.syscall, args: step.args, purpose: step.purpose, callId, executionId: open.executionId, pid: SHIP.pid, runId: run.runId });
  announce("waiting_tool", run.runId);
  broadcast("ledger.changed", { lines: [ledgerLine(open, run.runId, null, null)] });
}

/** The tool ends: the result is recorded, then announced, then the changed history is pointed at, and the ledger row closes. */
function finishTool(run: OpenRun, cancelled = false): void {
  const open = run.open;
  if (!open) return;
  run.open = null;
  const { step } = open;
  const outcome = cancelled ? "cancelled" : step.failure ? "failed" : "completed";
  const error = cancelled ? "Interrupted by user" : step.failure;
  appendGroup(run.runId, [{ kind: "result", payload: { callId: open.callId, tool: step.tool, outcome, output: cancelled ? null : step.output, media: [], resources: [], ...(error ? { error: { message: error } } : undefined) } }]);
  broadcast("proc.run.tool.finished", { pid: SHIP.pid, runId: run.runId, executionId: open.executionId, callId: open.callId, outcome, timestamp: Date.now() });
  changed(["messages"], { runId: run.runId, messageId: world.messageId });
  broadcast("ledger.changed", { lines: [ledgerLine(open, run.runId, cancelled ? "cancelled" : step.failure ? "failed" : "ok", error ?? null)] });
}

/** A whole step: think, run the tool for its time, record the result. */
async function play(run: OpenRun, step: Step): Promise<void> {
  const callId = `call-${run.runId}-${world.recordId + 1}`;
  await think(run, step, callId);
  if (!live(run)) return;
  startTool(run, step, callId);
  await wait(jitter(step.ms));
  if (!live(run)) return;
  finishTool(run);
  announce("running", run.runId);
  await wait(jitter(350));
}

async function askApproval(run: OpenRun, scenario: ApprovalScenario): Promise<void> {
  const callId = `call-${run.runId}-${world.recordId + 1}`;
  await think(run, scenario.step, callId);
  if (!live(run)) return;
  const step = scenario.step;
  const request: ProcHilRequest = {
    pid: SHIP.pid, requestId: `hil-${callId}`, runId: run.runId, conversationId: SHIP_CONVERSATION,
    callId, toolName: step.tool, syscall: step.syscall, target: step.place, args: step.args, createdAt: Date.now(),
  };
  if (step.purpose) request.purpose = step.purpose;
  run.approval = { ...scenario, request };
  announce("waiting_hil", run.runId);
  changed(["hil"], { runId: run.runId, pendingHil: request });
  broadcast("proc.run.hil.requested", request);
}

/** A denied or interrupted approval records an outcome without dispatching the call. */
function declineApproval(run: OpenRun, approval: PendingApproval, outcome: "denied" | "cancelled"): void {
  const message = outcome === "denied" ? "Denied by user" : "Interrupted by user";
  appendGroup(run.runId, [{ kind: "result", payload: {
    callId: approval.request.callId, tool: approval.step.tool, outcome, output: null,
    media: [], resources: [], error: { message },
  } }]);
  changed(["messages", "hil"], { runId: run.runId, pendingHil: null });
}

async function resumeApproval(run: OpenRun, approval: PendingApproval, decision: "approve" | "deny"): Promise<void> {
  if (!live(run)) return;
  if (decision === "approve") {
    startTool(run, approval.step, approval.request.callId);
    await wait(jitter(approval.step.ms));
    if (!live(run)) return;
    finishTool(run);
    announce("running", run.runId);
  } else {
    declineApproval(run, approval, "denied");
  }
  await send(run, decision === "approve" ? approval.approved : approval.denied, true);
}

function interrupt(run: OpenRun): void {
  run.superseded = true;
  if (run.approval) {
    const approval = run.approval;
    run.approval = null;
    declineApproval(run, approval, "cancelled");
  }
  finishTool(run, true);
  finishRun(run, null);
}

/** The reply is a Send: its text streams to the conversation while the tool call streams to observers; the commit records both. */
async function send(run: OpenRun, text: string, streamed: boolean, finish = true, choices?: string[]): Promise<void> {
  const callId = `call-${run.runId}-send-${world.recordId + 1}`;
  const content: AssistantContent[] = [{ type: "toolCall", id: callId, name: "Send", arguments: {} }];
  stream(run, { type: "toolcall_start", contentIndex: 0, partial: partial(content) });
  const started = { conversationId: SHIP_CONVERSATION, messageId: `draft-${callId}`, processId: SHIP.pid, runId: run.runId, timestamp: Date.now() };
  broadcast("message.started", started);
  if (streamed) {
    let written = "";
    for (const piece of text.split(/(?<=\s)/)) {
      await wait(jitter(45));
      if (!live(run)) return;
      written += piece;
      content[0] = { type: "toolCall", id: callId, name: "Send", arguments: { text: written } };
      stream(run, { type: "toolcall_delta", contentIndex: 0, delta: JSON.stringify(piece), partial: partial(content) });
      broadcast("message.delta", { ...started, delta: piece });
    }
    await wait(200);
  } else {
    await wait(jitter(500));
    if (!live(run)) return;
    broadcast("message.delta", { ...started, delta: text });
  }
  if (!live(run)) return;
  const call: AiToolCall = { type: "toolCall", id: callId, name: "Send", arguments: { text, ...(choices ? { choices } : undefined) } };
  content[0] = call;
  stream(run, { type: "toolcall_end", contentIndex: 0, toolCall: call, partial: partial(content) });
  stream(run, { type: "done", reason: "toolUse", message: { ...partial(content), stopReason: "toolUse" } });
  appendGroup(run.runId, [
    { kind: "note", payload: { text: "", thinking: [{ type: "thinking", thinking: "I have what I need; tell them plainly." }] } },
    { kind: "call", payload: { callId, tool: "Send", syscall: null, args: { text, ...(choices ? { choices } : undefined) }, target: null, runId: run.runId } },
  ], { provider: MODEL });
  const message = record("ship", text, Date.now(), run.runId, choices);
  broadcast("message.committed", { message, directed: true });
  appendGroup(run.runId, [
    { kind: "message", payload: { direction: "out", text, media: [], origin: { kind: "run-control", provenance: { source: "process" } }, conversationId: SHIP_CONVERSATION, conversationMessageId: message.id, deliveryId: `send-${callId}` } },
    { kind: "result", payload: { callId, tool: "Send", outcome: "completed", output: { ok: true, action: "message", delivered: true }, media: [], resources: [] } },
  ]);
  if (finish) finishRun(run, text);
  else changed(["messages"], { runId: run.runId, messageId: world.messageId });
}

function finishRun(run: OpenRun, text: string | null): void {
  if (world.run === run) world.run = null;
  broadcast("proc.run.finished", { pid: SHIP.pid, runId: run.runId, status: "ok", result: { text }, delivery: { kind: "none" }, queuedCount: 0, timestamp: Date.now(), reason: "yield" });
  changed(["messages"], { runId: run.runId, messageId: world.messageId });
  announce("idle", null);
}

async function answer(run: OpenRun, trigger: string): Promise<void> {
  await wait(0);
  if (!live(run)) return;
  const approval = approvalFor(trigger);
  if (approval) {
    await askApproval(run, approval);
    return;
  }
  if (trigger === "/think") {
    const callId = `call-${run.runId}-${world.recordId + 1}`;
    await think(run, RUN[0], callId);
    if (live(run)) startTool(run, RUN[0], callId);
    return; // held until /reply or /stream
  }
  if (trigger === "/run" || trigger === "/run-long" || trigger === "/run-old" || trigger === "/run-updates") {
    const long = trigger === "/run-long" || trigger === "/run-updates";
    const steps = long ? RUN_LONG : trigger === "/run-old" ? RUN.map((step) => ({ ...step, purpose: undefined })) : RUN;
    for (const [index, step] of steps.entries()) {
      if (!live(run)) return;
      await play(run, step);
      if (live(run) && trigger === "/run-updates" && (index === 2 || index === 5)) {
        await send(run, index === 2
          ? "The drive is nearly full. I’m checking the backup layout before changing anything."
          : "The dry run succeeded with the current Work folder. I’m checking the cache size and saving what I found.", true, false);
      }
    }
    if (live(run)) await send(run, long ? RUN_LONG_REPLY : RUN_REPLY, true);
    return;
  }
  if (trigger === "/starters") {
    starters = null;
    await wait(jitter(900));
    if (!live(run)) return;
    await send(run, STARTERS_GREETING, false, false);
    await wait(jitter(1500));
    if (!live(run)) return;
    await send(run, STARTERS_OFFER, true, true, STARTERS);
    // an interrupted opener offered nothing, so there is nothing to answer yet
    if (!run.superseded) starters = STARTERS_OPENER;
    return;
  }
  if (starters !== null) {
    const move = startersMove(starters, question(run));
    await wait(jitter(900));
    if (!live(run)) return;
    if (move.turn.progress) {
      // Ship says what it is doing and keeps working: the result lands in the same run
      await send(run, move.turn.progress, true, false);
      await wait(jitter(2000));
      if (!live(run)) return;
    }
    await send(run, move.turn.text, true, true, move.turn.choices);
    // the sketch moves on only once its message landed; an interrupted turn is answered again
    if (!run.superseded) starters = move.next;
    return;
  }
  await wait(jitter(trigger === "/stream" || trigger === "/reply" || trigger === "/table" ? 600 : 1000));
  if (!live(run)) return;
  await send(run, trigger === "/stream" ? LONG_REPLY : trigger === "/reply" ? SHORT_REPLY : trigger === "/table" ? TABLE_REPLY : ECHO_REPLY, trigger === "/stream");
}

/** What the person answered in the message that opened this run, as they wrote or tapped it. */
function question(run: OpenRun): string {
  return run.question?.text.trim() ?? "";
}

/** After its opener the welcome marks itself waiting: work that follows the question without being a message, so its replies stay on offer. */
function startersWaiting(): Step {
  const command = "r12y update 1 --json '{\"state\":\"waiting\",\"blocker\":\"Waiting for the user to reply\"}'";
  return {
    think: "", thought: "They have not written yet. Mark the welcome waiting for their reply, then yield.",
    purpose: "note that the welcome is waiting for your reply", place: "gsv", tool: "Shell", syscall: "shell.exec",
    args: { input: command }, ms: 500, output: shell(command, "{\"revision\":3}"),
  };
}

/**
 * The Kernel wakes a fresh Ship for the welcome: the alarm's quiet beat, then a run with no question that
 * assembles its context in silence, thinks at length, and lands its first message whole. Clients hear
 * only `proc.run.started`, the thinking stream and the commit, as they do from the gateway.
 */
async function wake(): Promise<void> {
  if (world.run || world.messages.length > 0) return;
  await wait(jitter(1500));
  if (world.run || world.messages.length > 0) return;
  const run: OpenRun = { runId: "run-welcome", question: null, open: null, approval: null, superseded: false };
  world.run = run;
  announce("running", run.runId);
  broadcast("proc.run.started", { pid: SHIP.pid, runId: run.runId, reason: "r12y.ready", queuedCount: 0, timestamp: Date.now() });
  changed(["context"], { context: contextState(run) });
  await wait(jitter(2500));
  if (!live(run)) return;
  const thought = fresh === "starters" ? STARTERS_FIRST_THOUGHT : FIRST_THOUGHT;
  const content: AssistantContent[] = [{ type: "thinking", thinking: "" }];
  stream(run, { type: "thinking_start", contentIndex: 0, partial: partial(content) });
  for (const piece of thought.split(/(?<=[,.;] )/)) {
    await wait(jitter(700));
    if (!live(run)) return;
    content[0] = { type: "thinking", thinking: `${thinkingBlock.parse(content[0]).thinking}${piece}` };
    stream(run, { type: "thinking_delta", contentIndex: 0, delta: piece, partial: partial(content) });
  }
  stream(run, { type: "thinking_end", contentIndex: 0, content: thought, partial: partial(content) });
  await wait(jitter(800));
  if (!live(run)) return;
  // No routed client, so nothing streams: a welcome message lands whole, with no receipt under it.
  const land = (text: string, choices?: string[]): void => {
    const message = record("ship", text, Date.now(), run.runId, choices);
    broadcast("message.committed", { message, directed: false });
    appendGroup(run.runId, [{ kind: "message", payload: { direction: "out", text, media: [], origin: { kind: "run-control", provenance: { source: "process" } }, conversationId: SHIP_CONVERSATION, conversationMessageId: message.id, deliveryId: `send-${run.runId}-${message.sequence}` } }]);
  };
  if (fresh !== "starters") {
    land(WELCOME);
    finishRun(run, WELCOME);
    return;
  }
  // The starters welcome is two messages in the one run, then the step the brief asks for after them.
  land(STARTERS_GREETING);
  changed(["messages"], { runId: run.runId, messageId: world.messageId });
  await wait(jitter(1500));
  if (!live(run)) return;
  land(STARTERS_OFFER, STARTERS);
  starters = STARTERS_OPENER;
  changed(["messages"], { runId: run.runId, messageId: world.messageId });
  await play(run, startersWaiting());
  if (live(run)) finishRun(run, null);
}

/** A control trigger while a run is open: the open step finishes and the run replies under the question that opened it. */
async function resolve(run: OpenRun, trigger: string): Promise<void> {
  await wait(0);
  if (!live(run)) return;
  finishTool(run);
  await send(run, trigger === "/stream" ? LONG_REPLY : SHORT_REPLY, trigger === "/stream");
}

type Sent = { message: ConversationMessage; runId: string };

function receive(text: string): Sent {
  const trigger = text.trim().toLowerCase();
  const open = world.run;
  if (open?.question && !open.approval && (trigger === "/reply" || trigger === "/stream")) {
    // The script stops at its next check; a continuation of the same run answers instead.
    const tail: OpenRun = { ...open, superseded: false };
    open.superseded = true;
    world.run = tail;
    void resolve(tail, trigger);
    return { message: open.question, runId: open.runId };
  }
  if (open) {
    // A new message while Ship is busy: the open run yields without a word, then the new one starts.
    interrupt(open);
  }
  const question = record("you", text, Date.now(), "");
  const runId = `run-${question.sequence}`;
  window.setTimeout(() => {
    broadcast("message.committed", { message: question, directed: true });
    void answer(startRun(question), trigger);
  }, 0);
  return { message: question, runId };
}

/* ---------- the wire ---------- */

const pidArgs = z.object({ pid: z.string() });
const historyArgs = z.object({ pid: z.string(), since: z.string().optional() });
const conversationArgs = z.object({ conversationId: z.string(), beforeSequence: z.number().optional(), afterSequence: z.number().optional(), limit: z.number().optional() });
const searchArgs = z.object({ conversationId: z.string().optional(), query: z.string(), beforeSequence: z.number().optional(), limit: z.number().optional() });
const sendArgs = z.object({ conversationId: z.string(), text: z.string() });
const connectArgs = z.object({ protocol: z.number() });
const tokenArgs = z.object({ expiresAt: z.number().nullable().optional() });
const hilArgs = z.object({ pid: z.string().optional(), requestId: z.string(), decision: z.enum(["approve", "deny"]) });
const abortArgs = z.object({ pid: z.string().optional() });
const responsibilityListArgs = z.object({ states: z.array(z.enum(["open", "active", "waiting", "resolved", "cancelled"])).optional(), includeTerminal: z.boolean().optional(), offset: z.number().optional(), limit: z.number().optional() });
const fsReadArgs = z.object({
  target: z.string().optional(), path: z.string(), offset: z.number().optional(), limit: z.number().optional(), maxBytes: z.number().optional(),
  representation: z.enum(["content", "resource", "reference"]).optional(),
});
/** Fixture files never change, so one revision names every one of them. */
const MOCK_REVISION = "mock-1";
const homePath = (path: string) => path === "." ? OWNER.home : path.replace(/^~(?=\/|$)/, OWNER.home);
const scheduleListArgs = z.object({ includeDisabled: z.boolean().optional(), offset: z.number().optional(), limit: z.number().optional() });

function respond<T>(id: string, data: T): string {
  return JSON.stringify({ type: "res", id, ok: true, data });
}

function refuse(id: string, code: number, message: string, details?: JsonValue): string {
  return JSON.stringify({ type: "res", id, ok: false, error: { code, message, ...(details === undefined ? undefined : { details }) } });
}

/** Whether this tab's owner added a password in Settings. */
let mockPasswordSet = false;

/* a case may answer later, as the real Kernel does for work that hashes or waits; the socket delivers either */
function route(socket: MockSocket, id: string, call: string, args: JsonValue): string | Promise<string> {
  switch (call) {
    case "sys.connect":
      if (settingUp()) return refuse(id, 425, "Setup required", { setupMode: true, setupFeatures: ["language", "email-sign-in"],
        ...(fresh === "setup" ? undefined : { consentRequired: false }) });
      world.sockets.add(socket);
      // Signing in wakes a fresh Ship for its welcome, as the Kernel does.
      if (fresh) void wake();
      return respond(id, connectResult(connectArgs.safeParse(args).data?.protocol ?? 4));
    case "sys.token.create": {
      const token: SysTokenCreateResult = { token: { tokenId: SEEDED_TOKEN_ID, token: "mock-session-token", tokenPrefix: "mock", uid: OWNER.uid, kind: "human", label: "gsv-ui-session", peerId: null, createdAt: Date.now(), expiresAt: tokenArgs.parse(args).expiresAt ?? null } };
      return respond(id, token);
    }
    case "sys.token.revoke": return respond(id, { revoked: true });
    case "sys.token.list": return respond(id, { tokens: [] });
    case "sys.config.get": {
      const key = z.object({ key: z.string().optional() }).parse(args).key;
      return respond(id, { entries: [...STORED_CONFIG].filter(([stored]) => key === undefined || stored === key).flatMap(([stored, storage]) => {
        const value = window.localStorage.getItem(storage);
        return value === null ? [] : [{ key: stored, value }];
      }) });
    }
    case "sys.config.set": {
      const { key, value } = z.object({ key: z.string(), value: z.string() }).parse(args);
      const storage = STORED_CONFIG.get(key);
      if (!storage) return refuse(id, 501, `The mock gateway does not implement ${call} for ${key}.`);
      window.localStorage.setItem(storage, value);
      return respond(id, { ok: true });
    }
    case "sys.setup":
      // Activation takes a moment, as a new Ship's does.
      return new Promise((resolve) => setTimeout(resolve, 1500)).then(() => {
        if (setupFailures > 0) { setupFailures--; return refuse(id, 503, "The Ship could not start. Try again in a moment."); }
        window.sessionStorage.setItem(SET_UP_FLAG, "1");
        return respond(id, { server: { version: "0.6.0", release: "mock" }, rootLocked: false,
        user: { uid: OWNER.uid, gid: OWNER.uid, gids: [OWNER.uid], username: OWNER.username, home: OWNER.home, cwd: OWNER.home },
        session: { tokenId: SEEDED_TOKEN_ID, expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000 } });
      });
    case "account.list": return respond(id, { accounts });
    case "account.recovery.options": return respond(id, { emailSignIn: true });
    case "account.signin.start": return respond(id, { accepted: true });
    case "account.signin.redeem": return z.object({ code: z.string() }).parse(args).code === "000000"
      ? refuse(id, 400, "Email sign-in failed. Check the code, or request a new one.", { signIn: "invalid" })
      : respond(id, { username: OWNER.username, tokenId: SEEDED_TOKEN_ID, expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000 });
    case "account.password.status": return respond(id, { set: mockPasswordSet });
    case "account.password.set": mockPasswordSet = true; return respond(id, { updated: true });
    case "event.source.list": return respond(id, { sources: mockEventSources });
    case "event.source.update": {
      // SAFETY: the Settings page in this tab sends these shapes.
      const change = args as { name: string; notify?: "none" | "messenger"; ship?: "none" | "context" | "wake"; enabled?: boolean };
      const source = mockEventSources.find((entry) => entry.name === change.name);
      if (source) Object.assign(source, change);
      return respond(id, { source });
    }
    case "event.source.add": {
      // SAFETY: the Settings page in this tab sends these shapes.
      const input = args as EventSourceAddArgs;
      const webhook = input.webhook ?? "none";
      const senderSecret = input.senderSecret === true || input.secret !== undefined;
      const source: EventSource = {
        sourceId: `src_${input.name}`, name: input.name, label: input.name, notify: "messenger", ship: "none",
        shipChoices: webhook === "url" ? ["none", "context"] : ["none", "context", "wake"], webhook,
        ...(input.hmac ? { hmac: input.hmac } : undefined),
        ...(senderSecret ? { senderSecret: true } : undefined),
        ...(senderSecret && !input.secret ? { awaitingSecret: true } : undefined),
        enabled: true, createdBy: "person", updatedAtMs: Date.now(),
      };
      mockEventSources.push(source);
      return respond(id, { source, ...(webhook === "none" ? undefined : { webhookUrl: `https://esteve.ship.space/hooks/src_${input.name}` }), ...(webhook === "none" || webhook === "url" || senderSecret ? undefined : { secret: "mock-secret" }) });
    }
    case "event.source.rotate": {
      // SAFETY: the Work page in this tab sends these shapes.
      const input = args as { name: string; secret?: string };
      const source = mockEventSources.find((entry) => entry.name === input.name);
      if (source && input.secret) delete source.awaitingSecret;
      return respond(id, { source, ...(input.secret ? undefined : { secret: "mock-secret-2" }) });
    }
    case "event.list": {
      // SAFETY: the Work page in this tab sends these shapes.
      const name = (args as { source?: string }).source;
      const source = mockEventSources.find((entry) => entry.name === name);
      return respond(id, { events: source ? MOCK_EVENTS.filter((event) => event.sourceId === source.sourceId) : MOCK_EVENTS });
    }
    case "event.source.remove": {
      // SAFETY: the Settings page in this tab sends these shapes.
      const name = (args as { name: string }).name;
      const index = mockEventSources.findIndex((entry) => entry.name === name);
      if (index >= 0) mockEventSources.splice(index, 1);
      return respond(id, { removed: index >= 0 });
    }
    case "notify.rule.list": return respond(id, { rules: noticeRules });
    case "notify.rule.set": {
      const change = z.object({ kind: z.string(), notify: z.enum(["none", "messenger"]).optional(), ship: z.enum(["none", "context", "wake"]).optional() }).parse(args);
      const current = noticeRules.find((entry) => entry.kind === change.kind);
      if (!current) throw new Error(`Unknown kind: ${change.kind}`);
      const rule: NoticeRule = { ...current, notify: change.notify ?? current.notify, ship: change.ship ?? current.ship, changedBy: "person", updatedAtMs: Date.now() };
      noticeRules = noticeRules.map((entry) => entry === current ? rule : entry);
      return respond(id, { rule });
    }
    case "sys.target.list": return respond(id, { targets });
    case "sys.ledger.list": return respond(id, { lines: [...world.ledger].reverse(), nextCursor: null });
    case "proc.list": return respond(id, { processes: processes() });
    case "proc.observe":
    case "proc.unobserve": return respond(id, { ok: true, pid: pidArgs.parse(args).pid, observing: call === "proc.observe" });
    case "proc.history": {
      const { pid, since } = historyArgs.parse(args);
      return respond(id, history(pid, since));
    }
    case "proc.hil": {
      const { pid = SHIP.pid, requestId, decision } = hilArgs.parse(args);
      const run = world.run;
      const approval = run?.approval;
      if (pid !== SHIP.pid || !run || !approval || approval.request.requestId !== requestId) {
        return respond(id, { ok: false, error: "That approval is no longer pending." });
      }
      run.approval = null;
      announce("running", run.runId);
      changed(["hil"], { runId: run.runId, pendingHil: null });
      void resumeApproval(run, approval, decision);
      return respond(id, { ok: true, pid, requestId, decision, resumed: true, pendingHil: null });
    }
    case "proc.abort": {
      const { pid = SHIP.pid } = abortArgs.parse(args);
      if (pid !== SHIP.pid) return respond(id, { ok: false, error: "Only Ship runs are scripted in this mock." });
      const run = world.run;
      if (run) interrupt(run);
      const result: JsonObject = { ok: true, pid, aborted: run !== null };
      if (run) result.runId = run.runId;
      return respond(id, result);
    }
    case "conversation.ship": return respond(id, { conversation: conversation(SHIP.pid) });
    case "conversation.forProcess": return respond(id, { conversation: conversation(pidArgs.parse(args).pid) });
    case "conversation.history": {
      const { conversationId, beforeSequence = Infinity, afterSequence, limit = 100 } = conversationArgs.parse(args);
      if (conversationId === MARA_CONVERSATION) {
        const messages = maraThread.filter((message) => message.sequence < beforeSequence && message.sequence > (afterSequence ?? 0)).slice(-limit);
        return respond(id, { conversation: maraConversation(), messages, hasMore: false });
      }
      const ship = conversationId === SHIP_CONVERSATION;
      const all = ship ? world.messages : [];
      const eligible = all.filter((message) => message.sequence < beforeSequence && message.sequence > (afterSequence ?? 0));
      const messages = afterSequence === undefined ? eligible.slice(-limit) : eligible.slice(0, limit);
      return respond(id, { conversation: conversation(ship ? SHIP.pid : HELPER.pid), messages,
        hasMore: messages.length > 0 && all.some((message) => message.sequence < messages[0].sequence) });
    }
    case "conversation.search": {
      const { conversationId = SHIP_CONVERSATION, query, beforeSequence = Infinity, limit = 20 } = searchArgs.parse(args);
      const ship = conversationId === SHIP_CONVERSATION;
      const terms = query.toLowerCase().trim().split(/\s+/);
      const matches = (ship ? world.messages : []).filter((message) => message.sequence < beforeSequence
        && terms.every((term) => message.text.toLowerCase().includes(term))).reverse();
      const hits = matches.slice(0, limit).map(({ id, sequence, author, createdAt, text }) => ({ id, sequence, author, createdAt, snippet: text }));
      return respond(id, { conversation: conversation(ship ? SHIP.pid : HELPER.pid), hits,
        nextBeforeSequence: matches.length > limit ? hits.at(-1)!.sequence : null });
    }
    case "conversation.send": {
      const input = sendArgs.parse(args);
      const sent = receive(input.text);
      return respond(id, { message: sent.message, handlerPid: SHIP.pid, runId: sent.runId });
    }
    case "ai.transcription.create": {
      // The audio body is dropped (bodies are not carried here); the transcript is a fixture.
      const transcript: AiTranscriptionCreateResult = { text: "Can you check the studio backup and tell me if it finished", language: "en", duration: 3.2, provider: "mock", model: "mock-transcribe" };
      return respond(id, transcript);
    }
    /* Settings › Messengers: every messenger is deployed and unlinked, so each pairing flow can be looked at */
    case "adapter.list": return respond(id, { adapters: ["telegram", "slack", "discord", "whatsapp", "imessage"].map((adapter) => ({ adapter, available: true, enabled: true, canLink: true,
      supportsConnect: true, supportsDisconnect: true, supportsSend: true, supportsStatus: false, supportsActivity: false, supportsPairing: true,
      /* A linked messenger reports its account as connected; disconnecting drops both. */
      accounts: messengerLinks.filter((link) => link.adapter === adapter).map((link) => ({ accountId: link.accountId, connected: true, authenticated: true })) })) });
    case "adapter.pair.info": {
      const { adapter } = z.object({ adapter: z.string() }).parse(args);
      const fromLinks = adapter === "whatsapp" || adapter === "telegram" || adapter === "imessage";
      return respond(id, { adapter, accountId: `mock-${adapter}`, configured: true,
        ...(fromLinks ? { pairingLinks: true, setupUrl: `${window.location.origin}/chat/settings?section=messengers&messenger=${adapter}` } : undefined),
        ...(adapter === "whatsapp" ? { installUrl: "https://wa.me/31612345678", unreachableCallingCodes: ["55", "62"] } : adapter === "telegram" ? { botUsername: "ShipMockBot" } : adapter === "imessage" ? { installUrl: "sms:+13055550100" } : { installUrl: "https://example.invalid/install" }) });
    }
    case "adapter.pair.create": {
      const { adapter } = z.object({ adapter: z.string() }).parse(args);
      const code = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[byte & 31]).join("");
      const createdAt = Date.now();
      const words = encodeURIComponent(`Connect my Ship ${code.replace(/(.{4})(?=.)/g, "$1-")}`);
      const url = adapter === "whatsapp" ? `https://wa.me/31612345678?text=${words}`
        : adapter === "imessage" ? `sms:+13055550100?&body=${words}`
        : `https://t.me/ShipMockBot?start=${code}`;
      // Opening this link stands in for sending its message, without leaving for the real messenger:
      // a moment later the Kernel announces the new connection.
      const send = (event: MouseEvent) => {
        if (!(event.target instanceof Element) || event.target.closest("a")?.getAttribute("href") !== url) return;
        event.preventDefault();
        document.removeEventListener("click", send, true);
        window.setTimeout(() => {
          messengerLinks = messengerLinks.filter((link) => link.adapter !== adapter);
          messengerLinks.push({ adapter, accountId: `mock-${adapter}`, actorId: adapter === "whatsapp" ? "31612345678" : adapter === "imessage" ? "+14155550123" : "351913787780", uid: OWNER.uid, linkedByUid: OWNER.uid,
            createdAt: Date.now(), linkedAt: Date.now(), actorName: "Esteve", actorHandle: adapter === "whatsapp" ? "+31•••••••78" : adapter === "telegram" ? "@esteve" : adapter === "imessage" ? "+14•••••••23" : undefined });
          broadcast("adapter.status", { adapter, accountId: `mock-${adapter}` });
        }, 2_000);
      };
      document.addEventListener("click", send, true);
      return respond(id, { adapter, code: code.replace(/(.{4})(?=.)/g, "$1-"), url, createdAt, expiresAt: createdAt + 600_000 });
    }
    case "adapter.pair.inspect": {
      const { adapter, code } = z.object({ adapter: z.string(), code: z.string() }).parse(args);
      // As the Kernel does: twelve unambiguous characters, any case, dashes and spaces ignored.
      if (!/^[A-HJ-NP-Z2-9]{12}$/.test(code.trim().toUpperCase().replace(/[\s-]+/g, ""))) throw new Error("Pairing code is invalid");
      return respond(id, { adapter, accountId: `mock-${adapter}`, actorId: "mock-actor", surfaceId: "mock-surface", actorName: "Esteve", actorHandle: "+31 6 12345678", expiresAt: Date.now() + 600_000, linked: false });
    }
    case "adapter.pair.confirm": {
      const { adapter } = z.object({ adapter: z.string(), code: z.string() }).parse(args);
      // The link shows up in Settings and on the first-run screen, as the Kernel's identity link would.
      if (!messengerLinks.some((link) => link.adapter === adapter)) messengerLinks.push({ adapter, accountId: `mock-${adapter}`, actorId: "mock-actor", uid: OWNER.uid, linkedByUid: OWNER.uid, createdAt: Date.now() });
      return respond(id, { paired: true, adapter, accountId: `mock-${adapter}`, actorId: "mock-actor", surfaceId: "mock-surface", uid: OWNER.uid });
    }
    case "contact.list": return respond(id, { contacts: fresh ? [] : [maraContact] });
    case "conversation.inbox": {
      const { attentionOnly, archived = false } = z.object({ attentionOnly: z.boolean().optional(), archived: z.boolean().optional() }).parse(args);
      const entry = maraInboxEntry();
      const listed = !fresh && entry.view.archived === archived && (!attentionOnly || entry.unread);
      return respond(id, { entries: listed ? [entry] : [] });
    }
    case "conversation.view.update": {
      const { conversationId, readThroughSequence } = z.object({ conversationId: z.string(), readThroughSequence: z.number().optional() }).parse(args);
      if (conversationId !== MARA_CONVERSATION) throw new Error(`Unexpected conversation ${conversationId}`);
      if (readThroughSequence !== undefined) maraView.readThroughSequence = Math.max(maraView.readThroughSequence, readThroughSequence);
      maraView.revision += 1;
      broadcast("conversation.changed", { conversationId: MARA_CONVERSATION, viewOnly: true });
      return respond(id, { entry: maraInboxEntry() });
    }
    case "contact.send": {
      const { contactId, text, idempotencyKey = crypto.randomUUID() } = z.object({ contactId: z.string(), text: z.string(), idempotencyKey: z.string().optional() }).parse(args);
      if (contactId !== MARA_CONTACT_ID) throw new Error(`Unexpected contact ${contactId}`);
      let send = maraSends.get(idempotencyKey);
      /* the same id the client predicts for its pending bubble, so history replaces it instead of doubling it */
      if (!send) {
        send = contactSendMessageId(contactId, maraContact.generation, idempotencyKey).then((messageId): ContactSendResult => {
          const sequence = maraThread.length + 1;
          maraThread.push({ id: messageId, conversationId: MARA_CONVERSATION, sequence, author: { kind: "user", uid: OWNER.uid }, text,
            social: { threadId: "mara-thread", reference: { did: OWN_DID, messageId }, provenance: { kind: "human" } },
            origin: { kind: "client", clientId: "web" }, createdAt: Date.now() });
          broadcast("conversation.changed", { conversationId: MARA_CONVERSATION, latestSequence: sequence });
          return { deliveryId: `mara-delivery-${sequence}`, conversationId: MARA_CONVERSATION, state: "delivered" };
        });
        maraSends.set(idempotencyKey, send);
      }
      return send.then((result) => respond(id, result));
    }
    /* a message request sent from People: kept in this tab so the requests view can list it */
    case "approach.create": {
      const { displayName, did } = z.object({ displayName: z.string(), did: z.string() }).parse(args);
      const now = Date.now();
      const approach: ApproachSummary = { id: `mock-approach-${approaches.length + 1}`, direction: "outgoing",
        requestId: `mock-approach-${approaches.length + 1}`, peerDid: did, displayName,
        conversationId: `approach:${approaches.length + 1}`, state: "pending", revision: 1, delivery: "received",
        createdAtMs: now, updatedAtMs: now, expiresAtMs: now + 7 * 24 * 3_600_000 };
      approaches.push(approach);
      return respond(id, { approach });
    }
    case "approach.list": {
      const { direction, status = "active" } = z.object({ direction: z.enum(["incoming", "outgoing"]), status: z.enum(["active", "history"]).optional() }).parse(args);
      const pending = (approach: ApproachSummary) => ["preparing", "pending", "accepting"].includes(approach.state);
      return respond(id, { approaches: direction === "outgoing" ? approaches.filter((approach) => pending(approach) === (status === "active")) : [] });
    }
    case "profile.get": return respond(id, { profile: ownProfile });
    case "profile.update": {
      const { fields } = z.object({ expectedRevision: z.number(), fields: z.object({
        displayName: z.string(), about: z.string(), contactPolicy: z.enum(["requests", "closed"]),
      }) }).parse(args);
      // Every change publishes.
      const revision = ownProfile.revision + 1;
      ownProfile = { ...ownProfile, revision, fields, cid: `bafyreimockprofile${revision}` };
      return respond(id, { profile: ownProfile });
    }
    case "profile.resolve": {
      const { address } = z.object({ address: z.string() }).parse(args);
      const handle = /^https?:\/\//i.test(address) ? new URL(address).host : address.replace(/^@/, "");
      return respond(id, { profile: { did: MARA_DID, handle, cid: "bafyreimockmara", url: `https://${handle}`,
        displayName: "Mara", about: "Design, good coffee, and making things together.", contactPolicy: "requests" } });
    }
    case "atproto.identity": return respond(id, { identity: { did: OWN_DID, handle: "esteve.ship.space", host: "https://pds.ship.space" }, takedowns: [] });
    case "atproto.blob.read": {
      const { cid } = z.object({ cid: z.string() }).parse(args);
      return cid === PUBLISHED_PICTURE_CID
        ? socket.textResponse(id, { mimeType: "image/svg+xml", size: PUBLISHED_PICTURE.length }, PUBLISHED_PICTURE)
        : refuse(id, 404, `No file with CID ${cid} on this Ship`);
    }
    case "contact.request.list": return respond(id, { requests: [] });
    case "sys.pair.create": {
      /* the same id answers with the invitation it already made, so the browser's retry and cancel reconcile */
      const { id: pairingId, targetId, label } = pairCreateArgs.parse(args);
      const existing = pairings.get(pairingId);
      if (existing) return respond(id, { pairing: pairingNow(existing) });
      const createdAt = Date.now();
      const pairing: DevicePairing = { id: pairingId, username: OWNER.username, targetId, label: label.trim(), createdAt, expiresAt: createdAt + PAIRING_TTL_MS, state: "pending" };
      pairings.set(pairingId, pairing);
      return respond(id, { pairing });
    }
    case "sys.pair.list": return respond(id, { pairings: [...pairings.values()].map(pairingNow).sort((a, b) => b.createdAt - a.createdAt) });
    case "sys.pair.cancel": {
      const { id: pairingId } = z.object({ id: z.string() }).parse(args);
      const current = pairings.get(pairingId);
      if (!current) return refuse(id, 404, "Pairing invitation not found");
      const pairing: DevicePairing = pairingNow(current).state === "pending" ? { ...current, state: "cancelled" } : pairingNow(current);
      pairings.set(pairingId, pairing);
      return respond(id, { pairing });
    }
    case "sys.link.list": return respond(id, { links: messengerLinks });
    case "adapter.pair.disconnect": {
      const { adapter, accountId, actorId } = z.object({ adapter: z.string(), accountId: z.string(), actorId: z.string() }).parse(args);
      const before = messengerLinks.length;
      messengerLinks = messengerLinks.filter((link) => !(link.adapter === adapter && link.accountId === accountId && link.actorId === actorId));
      return respond(id, { disconnected: messengerLinks.length < before, adapter, accountId, actorId });
    }
    case "r12y.list": {
      const { states, includeTerminal, offset = 0, limit = 100 } = responsibilityListArgs.parse(args);
      const records = responsibilities.filter((record) => states ? states.includes(record.state) : includeTerminal || !["resolved", "cancelled"].includes(record.state));
      return respond(id, { responsibilities: records.slice(offset, offset + limit), count: records.length, revision: 1 });
    }
    case "r12y.source.list": return respond(id, { sources: responsibilitySources });
    case "r12y.source.update": {
      const update = z.object({ id: z.string(), enabled: z.boolean() }).parse(args);
      const source = responsibilitySources.find((entry) => entry.id === update.id);
      if (!source || source.control !== "configurable") return refuse(id, 403, "This responsibility is always on");
      source.enabled = update.enabled;
      return respond(id, { source });
    }
    case "r12y.get": {
      const { id: recordId } = z.object({ id: z.string() }).parse(args);
      const responsibility = responsibilities.find((record) => record.id === recordId);
      return responsibility ? respond(id, { responsibility, revision: 1 }) : refuse(id, 404, "Responsibility not found");
    }
    case "r12y.update": {
      const input = z.object({ id: z.string(), expectedRevision: z.number(), patch: z.object({ state: z.literal("cancelled") }) }).parse(args);
      const responsibility = responsibilities.find((record) => record.id === input.id);
      if (!responsibility) return refuse(id, 404, "Responsibility not found");
      if (responsibility.revision !== input.expectedRevision) return refuse(id, 409, "Responsibility changed");
      responsibility.state = input.patch.state; responsibility.revision++;
      broadcast("r12y.changed", { revision: responsibility.revision });
      return respond(id, { responsibility, revision: responsibility.revision });
    }
    case "sched.list": {
      const { includeDisabled, offset = 0, limit = 100 } = scheduleListArgs.parse(args);
      const records = schedules.filter((record) => includeDisabled || record.enabled);
      return respond(id, { schedules: records.slice(offset, offset + limit), count: records.length });
    }
    case "sched.update": {
      const input = z.object({ id: z.string(), patch: z.object({ enabled: z.boolean() }) }).parse(args);
      const schedule = schedules.find((entry) => entry.id === input.id);
      if (!schedule) return refuse(id, 404, "Routine not found");
      schedule.enabled = input.patch.enabled;
      return respond(id, { schedule });
    }
    case "fs.read": {
      const read = fsReadArgs.parse(args);
      const path = homePath(read.path);
      const listing = (files: string[], directories: string[]) => respond(id, { ok: true, path, files, directories } satisfies FsReadResult);
      if (path === "/") return listing([], ["home"]);
      if (path === "/home") return listing([], ["esteve"]);
      if (path === "/home/esteve") return listing(["notes.md"], ["notes"]);
      if (path === "/home/esteve/notes") return listing(["backup.sh", "backups.md", "drive.png", "mara.md", "studio.pdf", "sync.log"], ["calls"]);
      if (path === "/home/esteve/notes/calls") return listing(["mara-pricing.md"], []);
      const file = mockFile(path);
      const bytes = file.bytes();
      const kind: "text" | "image" | "file" = file.contentType.startsWith("text/") ? "text" : file.contentType.startsWith("image/") ? "image" : "file";
      const meta = { ok: true as const, path, kind, contentType: file.contentType, size: bytes.byteLength };
      // `reference` answers any file by reference alone; `resource` does so for images and reads text
      if (read.representation === "reference" || (read.representation === "resource" && kind === "image")) {
        const resource: FileResourceReference = { type: "file", target: read.target?.trim() || "gsv", path, revision: MOCK_REVISION, contentType: file.contentType, size: bytes.byteLength };
        return respond(id, { ...meta, resource } satisfies FsReadResult);
      }
      if (kind === "image") return socket.bytesResponse(id, meta satisfies FsReadResult, bytes);
      if (kind === "file") return respond(id, { ok: false, error: `Binary file (${file.contentType}, ${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB) — not readable as text` } satisfies FsReadResult);
      const { text, lines, truncated, nextOffset } = readTextLines(new TextDecoder().decode(bytes), read.offset, read.limit, read.maxBytes);
      // a cut-off read says so, and where the next one starts when it knows
      const page = !truncated ? { ...meta, lines }
        : nextOffset === undefined ? { ...meta, lines, truncated }
        : { ...meta, lines, truncated, nextOffset };
      return socket.textResponse(id, page satisfies FsReadResult, text);
    }
    case "fs.transfer.send": {
      const { path: requestedPath, revision } = z.object({ target: z.string().optional(), path: z.string(), revision: z.string().optional() }).parse(args);
      const path = homePath(requestedPath);
      if (revision !== undefined && revision !== MOCK_REVISION) return respond(id, { ok: false, error: `${path} has changed since that revision` } satisfies FsTransferSendResult);
      const file = mockFile(path);
      const bytes = file.bytes();
      return socket.bytesResponse(id, { ok: true, path, size: bytes.byteLength, contentType: file.contentType, revision: MOCK_REVISION } satisfies FsTransferSendResult, bytes);
    }
    case "sys.mcp.list": return respond(id, { servers: [] });
    case "repo.list": return respond(id, { repos: [] });
    default: return refuse(id, 501, `The mock gateway does not implement ${call}.`);
  }
}

/** The WebSocket the client thinks it opened; the other end is this module. */
class MockSocket extends EventTarget implements WebSocket {
  private nextStreamId = 2;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readonly url: string;
  readonly protocol = "";
  readonly extensions = "";
  readonly bufferedAmount = 0;
  binaryType: BinaryType = "blob";
  readyState = 0;
  onopen: WebSocket["onopen"] = null;
  onmessage: WebSocket["onmessage"] = null;
  onerror: WebSocket["onerror"] = null;
  onclose: WebSocket["onclose"] = null;

  constructor(url: string | URL) {
    super();
    this.url = String(url);
    queueMicrotask(() => {
      if (this.readyState !== this.CONNECTING) return;
      this.readyState = this.OPEN;
      this.dispatchEvent(new Event("open"));
    });
  }

  /** A frame from the gateway's side of the wire. */
  deliver<T>(frame: T): void {
    this.deliverText(JSON.stringify(frame));
  }

  /** The small preview fixture fits in the protocol's initial receive window. */
  textResponse<T>(id: string, data: T, text: string): string {
    return this.bytesResponse(id, data, new TextEncoder().encode(text));
  }

  /** Every fixture body, the 1.2 MB PDF included, fits in the protocol's initial 4 MB receive window, so it goes as one frame. */
  bytesResponse<T>(id: string, data: T, bytes: Uint8Array): string {
    const streamId = this.nextStreamId;
    this.nextStreamId += 2;
    window.setTimeout(() => {
      if (this.readyState === this.OPEN) this.dispatchEvent(new MessageEvent("message", {
        data: buildBinaryFrame(streamId, BINARY_FRAME_DATA | BINARY_FRAME_END, bytes),
      }));
    }, 0);
    return JSON.stringify({ type: "res", id, ok: true, data, body: { streamId, length: bytes.length } });
  }

  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    const text = z.string().safeParse(data);
    if (!text.success) return; // bodies are not carried here
    const frame = wireFrameSchemas.request.safeParse(JSON.parse(text.data));
    if (!frame.success) return; // cancels and other signals need no answer
    const { id, call, args } = frame.data;
    const deliver = async () => {
      try {
        this.deliverText(await route(this, id, call, args));
      } catch (error) {
        this.deliverText(refuse(id, 400, error instanceof Error ? error.message : "Bad request"));
      }
    };
    queueMicrotask(() => { void deliver(); });
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === this.CLOSED) return;
    this.readyState = this.CLOSED;
    world.sockets.delete(this);
    this.dispatchEvent(new CloseEvent("close", { code, reason, wasClean: true }));
  }

  private deliverText(data: string): void {
    if (this.readyState !== this.OPEN) return;
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}
