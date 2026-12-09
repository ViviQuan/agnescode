import { describe, expect, test } from "bun:test"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import type { LanguageModelV3StreamPart } from "@ai-sdk/provider"
import path from "path"

// Bun applies a patch only to the exact `name@version` named in
// `patchedDependencies`. Bumping the dependency without regenerating the patch
// does not fail `bun install`; the patch just stops applying and the runtime
// silently loses whatever the patch fixed. This pins the two together for the
// packages that ship in the CLI.
const root = path.resolve(import.meta.dir, "../../..")
const workspaces = ["packages/opencode", "packages/core"]
const patched = (await Bun.file(path.join(root, "package.json")).json()).patchedDependencies as Record<string, string>

describe("patched dependencies", () => {
  test("openai-compatible preserves tool call IDs when a streamed opener omits one", async () => {
    const chunks = [
      {
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                { index: 0, type: "function", function: { name: "bash", arguments: '{"a":' } },
                { index: 1, id: "existing-id", type: "function", function: { name: "read", arguments: '{"b":' } },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      {
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                { index: 0, function: { arguments: "1}" } },
                { index: 1, function: { arguments: "2}" } },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    ]
    const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n"
    const provider = createOpenAICompatible({
      name: "test",
      baseURL: "https://example.com",
      fetch: Object.assign(async () => new Response(body, { headers: { "content-type": "text/event-stream" } }), {
        preconnect: fetch.preconnect,
      }),
    })
    const result = await provider.chatModel("test").doStream({ prompt: [] })
    const reader = result.stream.getReader()
    const events: LanguageModelV3StreamPart[] = []
    while (true) {
      const item = await reader.read()
      if (item.done) break
      events.push(item.value)
    }
    const starts = events.filter((event) => event.type === "tool-input-start")
    const calls = events.filter((event) => event.type === "tool-call")

    expect(starts).toHaveLength(2)
    expect(calls).toHaveLength(2)
    expect(starts[0].id).toBeTruthy()
    expect(calls[0]).toMatchObject({ toolCallId: starts[0].id, toolName: "bash", input: '{"a":1}' })
    expect(starts[1].id).toBe("existing-id")
    expect(calls[1]).toMatchObject({ toolCallId: "existing-id", toolName: "read", input: '{"b":2}' })
  })

  for (const key of Object.keys(patched)) {
    const at = key.lastIndexOf("@")
    const name = key.slice(0, at)
    const version = key.slice(at + 1)

    test(`${key} matches the installed version`, async () => {
      expect(await Bun.file(path.join(root, patched[key])).exists()).toBe(true)
      for (const workspace of workspaces) {
        const file = Bun.file(path.join(root, workspace, "node_modules", name, "package.json"))
        if (!(await file.exists())) continue
        const installed = (await file.json()).version as string
        expect(installed, `${workspace} resolves ${name}@${installed}; patch is for ${version}`).toBe(version)
      }
    })
  }
})
