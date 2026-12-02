import { lexer, type MarkedToken, type Token, type Tokens } from "marked";
import { z } from "zod";

/**
 * Renders agent Markdown as plain text, for a messenger that shows no formatting in a text
 * message: emphasis and code lose their marks, and a link's address follows its words with
 * nothing touching it, since some messengers take whatever touches an address into the link.
 */
export function renderPlainText(markdown: string): string {
  const trimmed = markdown.trim();
  if (!trimmed) return "";
  try {
    return renderBlocks(lexer(trimmed)).trim() || trimmed;
  } catch {
    return trimmed;
  }
}

function renderBlocks(tokens: Token[]): string {
  return tokens.filter(isMarkedToken).map(renderBlock).filter((block) => block.length > 0).join("\n\n");
}

function renderBlock(token: MarkedToken): string {
  switch (token.type) {
    case "space":
    case "def":
      return "";
    case "heading":
    case "paragraph":
      return renderInline(token.tokens);
    case "blockquote": {
      const content = renderBlocks(token.tokens);
      return content ? content.split("\n").map((line) => `> ${line}`).join("\n") : "";
    }
    case "list":
      return renderList(token);
    case "code":
      return token.text;
    case "table":
      return renderTable(token);
    case "hr":
      return "────────";
    case "html":
      return token.text || token.raw;
    case "text":
      return token.tokens ? renderInline(token.tokens) : token.text;
    default:
      return "";
  }
}

function renderList(token: Tokens.List): string {
  const start = token.start === "" ? 1 : token.start;
  return token.items.map((item, index) => {
    const prefix = item.task ? item.checked ? "☑ " : "☐ " : token.ordered ? `${start + index}. ` : "• ";
    const content = item.tokens.filter(isMarkedToken).map(renderBlock).filter(Boolean).join("\n").trim();
    if (!content) return "";
    const [firstLine, ...rest] = content.split("\n");
    return [`${prefix}${firstLine}`, ...rest.map((line) => `  ${line}`)].join("\n");
  }).filter(Boolean).join("\n");
}

function renderTable(token: Tokens.Table): string {
  return [token.header, ...token.rows]
    .map((cells) => cells.map((cell) => renderInline(cell.tokens)).join(" | "))
    .filter(Boolean)
    .join("\n");
}

function renderInline(tokens: Token[] | undefined): string {
  let text = "";
  let afterAddress = false;
  for (const token of (tokens ?? []).filter(isMarkedToken)) {
    const rendered = renderInlineToken(token);
    if (!rendered) continue;
    // A sentence's punctuation stands apart from an address, so no messenger takes it into the link.
    text += afterAddress && !/^\s/.test(rendered) ? ` ${rendered}` : rendered;
    afterAddress = (token.type === "link" || token.type === "image") && /:\S+$/.test(rendered);
  }
  return text;
}

function renderInlineToken(token: MarkedToken): string {
  switch (token.type) {
    case "text":
      return token.tokens ? renderInline(token.tokens) : token.text;
    case "strong":
    case "em":
    case "del":
      return renderInline(token.tokens);
    case "codespan":
    case "escape":
      return token.text;
    case "link":
      return renderLink(renderInline(token.tokens), token.href);
    case "image":
      return renderLink(renderInline(token.tokens) || token.text, token.href);
    case "br":
      return "\n";
    case "html":
      return token.text || token.raw;
    default:
      return "";
  }
}

function renderLink(label: string, href: string): string {
  const text = label.trim();
  let shown: string;
  try {
    shown = ["http:", "https:", "mailto:"].includes(new URL(href).protocol) ? href : "";
  } catch {
    shown = "";
  }
  if (!shown) return text || href;
  return !text || text === shown || `mailto:${text}` === shown ? text || shown : `${text} ${shown}`;
}

const markedTokenTypeSchema = z.enum([
  "blockquote", "br", "code", "codespan", "def", "del", "em", "escape",
  "heading", "hr", "html", "image", "link", "list", "list_item", "paragraph",
  "space", "strong", "table", "text",
]);

function isMarkedToken(token: Token): token is MarkedToken {
  return markedTokenTypeSchema.safeParse(token.type).success;
}
