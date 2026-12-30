/**
 * The warning rule (P14b; Ramin, 2026-11-13): every warning or error says what happened, why (only when Cairn knows; a
 * guess is named a guess), what Cairn is doing about it now, and what the person can do. These build the model-call
 * notices from the failure (what the provider said) and the connection check (what Cairn measured itself).
 */
import { noticeText, type Notice, type ProviderFailure } from "@cairn/protocol";
import { saysRegion } from "@cairn/providers";
import type { ProbeResult } from "./connectivity.js";

export { noticeText };

/** The cause in a few words, from the failure's code (never its text, which is the provider's). */
function cause(f: ProviderFailure): string {
  const c = f.code ?? "";
  if (c === "ENOTFOUND" || c === "EAI_AGAIN" || c === "EAI_NONAME" || c === "EAI_FAIL") return "the provider's name did not resolve (DNS)";
  if (c === "ECONNREFUSED") return "the connection was refused";
  if (c === "ECONNRESET" || c === "EPIPE") return "the connection was reset";
  if (c === "ENETUNREACH" || c === "EHOSTUNREACH" || c === "ENETDOWN") return "the network is unreachable";
  if (c === "network_changed") return "the network changed under the call";
  if (c === "incomplete") return "the answer stopped before it was complete";
  if (f.kind === "timeout") return c === "idle" ? "the answer stalled mid-stream" : "the provider did not answer in time";
  return "the connection was cut";
}

/** What the connection check found, as the "why" of a closed path. */
export function pathWhy(provider: string, probe: ProbeResult | undefined, internet: { state: "up" | "down" | "unknown"; why?: string | undefined }): { why?: string; guess?: boolean } {
  if (internet.state === "down" && internet.why?.startsWith("Windows")) return { why: internet.why, guess: false };
  if (internet.state === "down") return { why: `neither ${provider} nor Cairn's own address answered, so there seems to be no internet.`, guess: true };
  if (internet.state === "up" && probe?.state === "unreachable")
    return { why: `the internet works, but ${provider} does not answer from here: it may be down, or this network may block it.`, guess: true };
  if (probe?.state === "answers") return { why: `${provider} answers Cairn's check again, so the cut was brief.`, guess: false };
  return {};
}

/** The path to the model is closed: the session waits with no time limit. */
export function connectionNotice(provider: string, f: ProviderFailure, why: { why?: string; guess?: boolean }): Notice {
  return {
    what: `The connection to ${provider} was lost: ${cause(f)}${f.code ? ` (${f.code})` : ""}.`,
    ...(why.why ? { why: capital(why.why), guess: why.guess === true } : {}),
    doing:
      "Cairn is waiting with the task kept exactly where it was. It checks every few seconds, without using the model, and sends the same request again the moment the connection is back. A command already running goes on; a half-received reply is discarded.",
    can: "Nothing, if you can wait: the work goes on by itself. Or press Stop, or switch to another model.",
  };
}

/** The provider answers but refuses this network (403, 451): the session waits for the network to change. */
export function refusedNotice(provider: string, f: ProviderFailure): Notice {
  const region = saysRegion(f.message);
  return {
    what: `${provider} refused the request from this network (${f.status ?? 403}).`,
    ...(region
      ? { why: "The provider said it does not serve this country or region.", guess: false }
      : { why: "The provider does not serve this country or this IP address, or this key has no access to the model.", guess: true }),
    doing:
      "The connection to the model is cut. Cairn keeps the task where it was and tries again by itself when the network changes (a VPN turned on or off, another Wi-Fi). It does nothing to hide where you are.",
    can: "Change the network, or switch to another model or provider and continue.",
  };
}

/** The key was not accepted, or cannot be read: the session waits for the person to sign in again. */
export function signInNotice(provider: string, f: ProviderFailure | undefined, locked = false): Notice {
  if (locked)
    return {
      what: `Cairn cannot read the key for ${provider} from secure storage.`,
      why: "The system's key store is not available to Cairn right now.",
      guess: false,
      doing: "Cairn has paused this task at this point; nothing is lost.",
      can: "Enter the key again; the task goes on by itself as soon as it works. Or restart Cairn, or switch to another model.",
    };
  return {
    what: `${provider} did not accept the key for this account${f?.status ? ` (${f.status})` : ""}.`,
    why: "The key was revoked, has expired or was replaced.",
    guess: true,
    doing: "Cairn has paused this task at this point; nothing is lost and nothing is retried with the old key.",
    can: "Enter the key again; the task goes on by itself as soon as it works. Or switch to another model.",
  };
}

/**
 * L1: the provider answered that it has nothing to serve the request with right now (a router with no model server
 * free, a rate limit, overload). Waiting fixes it: the session waits and sends the same request again by itself.
 */
export function busyNotice(provider: string, f: ProviderFailure, pauseMs: number, round: number): Notice {
  const s = Math.max(1, Math.round(pauseMs / 1000));
  const what =
    f.kind === "rate_limited"
      ? `${provider} asked Cairn to slow down (rate limit${f.status ? `, ${f.status}` : ""}).`
      : f.code === "provider_overloaded" || f.code === "overloaded_error" || f.status === 529
        ? `${provider} is overloaded right now${f.status ? ` (${f.status})` : ""}.`
        : `${provider} has no model server available for this request right now${f.status ? ` (${f.status}${f.code ? ` ${f.code}` : ""})` : ""}.`;
  return {
    what: round > 1 ? `${what} That is ${round} times in a row.` : what,
    why: "The provider said so; the connection itself works.",
    guess: false,
    doing: `Cairn is waiting ${s} s and then sends the same request again by itself, as long as it takes; nothing is lost.`,
    can: "Nothing, if you can wait. Or press Stop, or switch to another model and continue.",
  };
}

/** A negative answer or a busy provider: the turn stops, and says what is needed. */
export function stopNotice(provider: string, f: ProviderFailure, cls: "negative" | "busy", attempts?: number): Notice {
  const stopped = "Cairn has stopped this task here; the work so far is kept.";
  switch (f.kind) {
    case "quota":
      return { what: `${provider} says this account's credit or quota is used up.`, doing: `${stopped} It does not retry, because waiting does not bring credit back.`, can: "Add credit with the provider, or switch to another model and continue." };
    case "context_too_long":
      return { what: `The conversation is longer than this model accepts (${provider} said so).`, doing: `${stopped} It does not retry the same request.`, can: "Switch to a model with a larger context, or unpin something large, and continue." };
    case "not_found":
      return { what: `${provider} does not know this model or address.`, why: "The model was removed, or the account's base address is wrong.", guess: true, doing: `${stopped} It does not retry.`, can: "Check the account's base address, or switch to another model and continue." };
    case "bad_request":
      if (f.status === 400 && f.code === "provisioned_throughput_disabled") {
        return {
          what: `${provider} denied access to this model (400).`,
          why: "Your organisation does not have Provisioned Throughput enabled for this model.",
          guess: false,
          doing: `${stopped} It does not retry the same request.`,
          can: "Ask your organisation's administrator to enable access, or switch to another model and continue.",
        };
      }
      return { what: `${provider} rejected Cairn's request as malformed${f.status ? ` (${f.status})` : ""}.`, why: "Cairn sent something this provider does not accept: a fault in Cairn, not in your code.", guess: false, doing: `${stopped} It does not retry the same request.`, can: "Switch to another model and continue, and tell UpFork if it happens again." };
    case "refused":
      return { what: `${provider} refused to answer this request${f.status ? ` (${f.status})` : ""}.`, why: f.message, guess: false, doing: `${stopped} It does not retry the same request.`, can: "Rephrase the task, or switch to another model and continue." };
    default:
      if (cls === "busy")
        return {
          what: f.kind === "rate_limited" ? `${provider} asked Cairn to slow down (rate limit).` : `${provider} had a problem on its side${f.status ? ` (${f.status})` : ""}.`,
          why: "The provider said so; the connection itself works.",
          guess: false,
          doing: `Cairn tried ${attempts ?? "several"} times and has stopped; the work so far is kept.`,
          can: "Continue to try again in a while, or switch to another model and continue.",
        };
      return { what: `The model call failed: ${f.message}`, doing: stopped, can: "Continue to try again, or switch to another model and continue." };
  }
}

/** The turn's closing words for a stopped model call, as one paragraph (the CLI prints it; the log keeps it). */
export function stopWords(n: Notice): string {
  return `The model call failed: ${noticeText(n)}`;
}

function capital(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
