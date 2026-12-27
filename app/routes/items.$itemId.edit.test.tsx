import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import EditItemPage from "./items.$itemId.edit";

const mockItem = {
  id: "item-1",
  name: "Hammer",
  description: "A sturdy hammer",
  category: "Tool",
  condition: "Good",
  photoKey: null,
  isAvailable: true,
  ownerUnavailable: false,
  ownerId: "user-1",
  createdAt: new Date("2024-01-01"),
  updatedAt: new Date("2024-01-01"),
  lendingRequests: [] as Array<{ status: string }>,
  itemTags: [
    {
      itemId: "item-1",
      tagId: "tag-1",
      tag: {
        id: "tag-1",
        name: "DIY",
        slug: "diy",
        createdAt: new Date("2024-01-01"),
      },
    },
  ],
};

vi.mock("@remix-run/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@remix-run/react")>();
  return {
    ...actual,
    Form: ({ children, ...props }: React.FormHTMLAttributes<HTMLFormElement>) => (
      <form {...props}>{children}</form>
    ),
    useLoaderData: () => ({ item: mockItem, photoUploadEnabled: false }),
    useActionData: () => undefined,
    useNavigation: () => ({ state: "idle", formData: undefined }),
  };
});

describe("item edit route", () => {
  beforeEach(() => {
    mockItem.lendingRequests = [];
  });

  it("renders the edit form with existing item values", () => {
    render(
      <MemoryRouter>
        <EditItemPage />
      </MemoryRouter>
    );

    expect(
      screen.getByRole("heading", { name: /edit item/i })
    ).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /item name/i })).toHaveValue(
      "Hammer"
    );
    expect(screen.getByRole("textbox", { name: /description/i })).toHaveValue(
      "A sturdy hammer"
    );
    expect(
      screen.getByRole("button", { name: /update item/i })
    ).toBeInTheDocument();
    expect(screen.getByText("DIY")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /cancel/i })).toHaveAttribute(
      "href",
      "/items/item-1"
    );
    expect(
      screen.getByRole("button", { name: /delete item/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /delete item/i })
    ).not.toBeDisabled();
  });

  it("disables delete when the item has an active lending queue", () => {
    mockItem.lendingRequests = [{ status: "PENDING" }];

    render(
      <MemoryRouter>
        <EditItemPage />
      </MemoryRouter>
    );

    expect(
      screen.getByRole("button", { name: /delete item/i })
    ).toBeDisabled();
    expect(
      screen.getByText(/clear the lending queue before deleting/i)
    ).toBeInTheDocument();
  });

  it("offers the hold and says a current loan is unaffected", () => {
    mockItem.lendingRequests = [{ status: "BORROWED" }];

    render(
      <MemoryRouter>
        <EditItemPage />
      </MemoryRouter>
    );

    const hold = screen.getByRole("checkbox", {
      name: /not lending this right now/i,
    });
    expect(hold).toBeEnabled();
    expect(hold).not.toBeChecked();
    expect(screen.getByText(/takes effect once it ends/i)).toBeInTheDocument();
  });
});
