import { createFileRoute } from "@tanstack/react-router";
import { handleApi } from "#/server/api.ts";

const handle = ({ request }: { request: Request }) => handleApi(request);

export const Route = createFileRoute("/api/$")({
	server: {
		handlers: {
			GET: handle,
			HEAD: handle,
			POST: handle,
			PUT: handle,
			DELETE: handle,
		},
	},
});
