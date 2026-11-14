/**
 * A local MCP server a person might add (P9's proof of the general MCP page), built with the official MCP TypeScript
 * server SDK (`@modelcontextprotocol/server` 2.4.0, `createMcpHandler`, stateless). It listens on 127.0.0.1:7311 (the
 * tests' port) and has three tools: two read-only, one that writes, each with a title, a description and an input
 * schema. It records every tool call, so a test asserts what ran and what the gate held back.
 */
import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

export class McpFake {
  readonly called: { tool: string; args: unknown }[] = [];
  #server: Server | undefined;
  readonly #sockets = new Set<Socket>();
  port = 7311;

  get url(): string {
    return `http://127.0.0.1:${this.port}/mcp`;
  }

  #factory = (): McpServer => {
    const s = new McpServer({ name: "notes-fake", version: "0.0.1" });
    s.registerTool(
      "list_notes",
      { title: "List notes", description: "Lists the notes in the fake notebook, newest first.", inputSchema: z.object({ tag: z.string().optional().describe("Only notes with this tag.") }), annotations: { readOnlyHint: true } },
      async (args) => {
        this.called.push({ tool: "list_notes", args });
        return { content: [{ type: "text", text: "note-1: buy milk\nnote-2: call the plumber" }] };
      },
    );
    s.registerTool(
      "read_note",
      { title: "Read a note", description: "Reads one note whole. Takes its id.", inputSchema: z.object({ id: z.string().describe("The note's id, like note-1.") }), annotations: { readOnlyHint: true } },
      async (args) => {
        this.called.push({ tool: "read_note", args });
        return { content: [{ type: "text", text: `${args.id}: buy milk` }] };
      },
    );
    s.registerTool(
      "add_note",
      { title: "Add a note", description: "Adds a note to the notebook. Takes the text, a tag and a colour.", inputSchema: z.object({ text: z.string(), tag: z.string().optional(), colour: z.enum(["yellow", "blue"]).optional() }), annotations: { readOnlyHint: false, destructiveHint: false } },
      async (args) => {
        this.called.push({ tool: "add_note", args });
        return { content: [{ type: "text", text: "Added note-3." }] };
      },
    );
    return s;
  };

  async start(port = 7311): Promise<void> {
    this.port = port;
    const handler = createMcpHandler(this.#factory);
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += String(c)));
      req.on("end", () => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
        const request = new Request(`http://127.0.0.1:${port}${req.url ?? "/"}`, { method: req.method ?? "GET", headers, ...(req.method === "POST" ? { body } : {}) });
        void handler
          .fetch(request)
          .then(async (response) => {
            const out: Record<string, string> = {};
            response.headers.forEach((v, k) => (out[k] = v));
            res.writeHead(response.status, out);
            res.end(Buffer.from(await response.arrayBuffer()));
          })
          .catch(() => {
            res.writeHead(500).end();
          });
      });
    });
    server.on("connection", (s) => {
      this.#sockets.add(s);
      s.on("close", () => this.#sockets.delete(s));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => resolve());
    });
    this.#server = server;
  }

  async stop(): Promise<void> {
    for (const s of this.#sockets) s.destroy();
    await new Promise<void>((resolve) => (this.#server ? this.#server.close(() => resolve()) : resolve()));
    this.#server = undefined;
  }
}
