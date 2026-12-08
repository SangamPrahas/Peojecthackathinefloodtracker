import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AuthGate } from "../components/AuthGate";
import { ChatDrawer } from "../components/ChatDrawer";
import { useAppStore } from "../store";
import { t } from "../i18n";

describe("ReliefMesh Two-Role UI", () => {
  it("renders AuthGate with only Admin and User quick-fill buttons and 112 notice", () => {
    render(<AuthGate onAuthenticated={async () => {}} />);
    expect(screen.getByRole("button", { name: "Admin" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "User" })).toBeInTheDocument();
    expect(screen.getByText(/In immediate danger, call 112/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Sign Up/i }));
    expect(screen.getByPlaceholderText(/Asha Devi/i)).toBeInTheDocument();
  });

  it("translates UI strings across en, hi, te", () => {
    expect(t("en", "footer112")).toContain("112");
    expect(t("hi", "footer112")).toContain("112");
    expect(t("te", "footer112")).toContain("112");
    expect(t("te", "tabHelp")).toBe("సహాయం");
  });

  it("renders ChatDrawer with role chips and 112 notice when opened", () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    useAppStore.setState({
      user: { id: 1, name: "Asha", role: "user", lang: "en" },
      chatOpen: true,
      lang: "en",
    });

    render(<ChatDrawer />);
    expect(screen.getByText(/Ask Assistant/i)).toBeInTheDocument();
    expect(screen.getByText(/In immediate danger, call 112/i)).toBeInTheDocument();
    expect(screen.getByText(/What is my request status\?/i)).toBeInTheDocument();
  });
});
