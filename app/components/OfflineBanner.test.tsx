import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import OfflineBanner, { SAVES_OFFLINE_ATTRIBUTE } from "./OfflineBanner";

function setOnline(isOnline: boolean) {
  vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(isOnline);
}

function renderPage() {
  const onClick = vi.fn((event: React.MouseEvent) => event.preventDefault());
  const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
  render(
    <>
      <a href="http://localhost:3000/items" onClick={onClick}>
        My items
      </a>
      <form onSubmit={onSubmit} data-testid="form" />
      <OfflineBanner />
    </>
  );
  return { onClick, onSubmit };
}

describe("OfflineBanner", () => {
  beforeEach(() => {
    // happy-dom starts at about:blank, where no link counts as same-origin.
    window.location.href = "http://localhost:3000/";
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stays out of the way while online", () => {
    setOnline(true);
    const { onClick, onSubmit } = renderPage();

    fireEvent.click(screen.getByText("My items"));
    fireEvent.submit(screen.getByTestId("form"));

    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(onClick).toHaveBeenCalledOnce();
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("holds back links and submits while offline, and says why", () => {
    setOnline(false);
    const { onClick, onSubmit } = renderPage();
    expect(screen.getByRole("status")).toHaveTextContent(/you're offline/i);

    fireEvent.click(screen.getByText("My items"));
    expect(screen.getByRole("status")).toHaveTextContent(/can't be opened/i);
    expect(onClick).not.toHaveBeenCalled();

    fireEvent.submit(screen.getByTestId("form"));
    expect(screen.getByRole("status")).toHaveTextContent(/wasn't sent/i);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("lets forms through that save to the device", () => {
    setOnline(false);
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <>
        <form
          onSubmit={onSubmit}
          data-testid="offline-form"
          {...{ [SAVES_OFFLINE_ATTRIBUTE]: "" }}
        />
        <OfflineBanner />
      </>
    );

    fireEvent.submit(screen.getByTestId("offline-form"));
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(screen.getByRole("status")).not.toHaveTextContent(/wasn't sent/i);
  });
});
