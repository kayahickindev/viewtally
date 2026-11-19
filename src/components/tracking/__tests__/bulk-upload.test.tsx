import "./dom-shims";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BulkUploadDialog, BULK_UPLOAD_PLACEHOLDER } from "../BulkUploadDialog";
import { Thumbnail } from "../Thumbnail";

const open = (onSubmit = vi.fn(async () => {})) =>
  render(
    <TooltipProvider>
      <BulkUploadDialog
        open
        onOpenChange={() => {}}
        accepts="video"
        collections={[{ value: "c1", label: "Lima" }]}
        onSubmit={onSubmit}
      />
    </TooltipProvider>,
  );

describe("BulkUploadDialog", () => {
  it("shows the dialog copy and placeholder, and starts disabled", () => {
    open();
    expect(screen.getByText("Add Links in Bulk")).toBeInTheDocument();
    expect(
      screen.getByText("Paste one or more links from TikTok, Instagram or Facebook."),
    ).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Links, one per line" })).toHaveAttribute(
      "placeholder",
      BULK_UPLOAD_PLACEHOLDER,
    );
    expect(screen.getByText("Upload CSV")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start Tracking" })).toBeDisabled();
  });

  it("counts unique video lines, explains the rest, and submits the trackable ones", async () => {
    const onSubmit = vi.fn(async () => {});
    open(onSubmit);
    fireEvent.change(screen.getByRole("textbox", { name: "Links, one per line" }), {
      target: {
        value: [
          "https://www.tiktok.com/@lima/video/7701900000000000002",
          "tiktok.com/@lima/video/7701900000000000002?lang=en",
          "https://www.instagram.com/reel/CReel100012/",
          "www.tiktok.com/@sample.creator",
          "not a profile",
        ].join("\n"),
      },
    });
    expect(screen.getByTestId("bulk-upload-count")).toHaveTextContent("2 unique");
    expect(screen.getByText("TikTok account: track it from All Accounts")).toBeInTheDocument();
    expect(screen.getByText("Not a link")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start Tracking (2)" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    const arg = (
      onSubmit.mock.calls[0] as unknown as [{ lines: unknown[]; collectionIds: string[] }]
    )[0];
    expect(arg.lines).toHaveLength(2);
    expect(arg.collectionIds).toEqual([]);
  });

  it("+ New turns into a name field with Create and Cancel", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "New" }));
    const name = screen.getByRole("textbox", { name: "New collection name" });
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();
    fireEvent.change(name, { target: { value: "Lima/October" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(screen.getByText("Lima/October (new)")).toBeInTheDocument();
  });
});

describe("Thumbnail", () => {
  it("falls back to the placeholder when the link has expired", () => {
    render(<Thumbnail src="https://cdn/expired.jpg" />);
    const tile = screen.getByTestId("thumbnail");
    expect(tile).toHaveAttribute("data-state", "image");
    fireEvent.error(tile.querySelector("img")!);
    expect(tile).toHaveAttribute("data-state", "placeholder");
  });
});
