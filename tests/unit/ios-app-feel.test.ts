import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { metadata, viewport } from "@/app/layout";
import manifest from "@/app/manifest";

const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");

describe("sensación de app en el teléfono", () => {
  it("usa letra de al menos 16 px en los campos táctiles para que iOS no haga zoom", () => {
    expect(css).toMatch(/@media \(pointer: coarse\)\s*\{\s*input, select, textarea \{ font-size: max\(1rem, 1em\); \}/);
  });

  it("quita el rebote solo cuando está instalada", () => {
    expect(css).toMatch(/@media \(display-mode: standalone\)\s*\{\s*html, body \{ overscroll-behavior: none; \}/);
  });

  it("no impide agrandar la pantalla con los dedos", () => {
    expect(viewport).not.toHaveProperty("maximumScale");
    expect(viewport).not.toHaveProperty("userScalable");
  });

  it("se declara como app instalable con los colores oscuros de la interfaz", () => {
    expect(metadata.appleWebApp).toMatchObject({ capable: true, title: "Finanzas" });
    expect(viewport.themeColor).toBe("#0d0f0d");
    expect(manifest()).toMatchObject({ display: "standalone", background_color: "#0d0f0d", theme_color: "#0d0f0d" });
  });
});
