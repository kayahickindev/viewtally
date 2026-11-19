// Any app path no route claims is a 404, shown inside the app shell.
import { createFileRoute, notFound } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/$")({
  beforeLoad: () => {
    throw notFound();
  },
});
