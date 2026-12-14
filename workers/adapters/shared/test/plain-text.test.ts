import { describe, expect, it } from "vitest";
import { renderPlainText } from "../src/plain-text";

describe("plain text", () => {
  it("reads as plain words", () => {
    expect(renderPlainText("## Today\n\n**Bold**, *soft*, ~~gone~~ and `code`\n\n- [ ] one\n- [x] two\n  - three\n\n1. first\n\n> quoted\n\n```js\nlet a = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |"))
      .toBe("Today\n\nBold, soft, gone and code\n\n☐ one\n☑ two\n  • three\n\n1. first\n\n> quoted\n\nlet a = 1;\n\na | b\n1 | 2");
  });

  it("keeps an address clear of the words and marks around it", () => {
    expect(renderPlainText("See [the site](https://example.com/a), then **go**.")).toBe("See the site https://example.com/a , then go.");
    expect(renderPlainText("Open https://example.com/a")).toBe("Open https://example.com/a");
    expect(renderPlainText("[x](javascript:alert(1))")).toBe("x");
    expect(renderPlainText("[me@a.test](mailto:me@a.test)")).toBe("me@a.test");
  });
});
