import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { MAX_IMAGE_BYTES } from "../../tokens/metadata-store";
import type { RunnerContext } from "../context";

const Image = z.object({ data: z.base64() });

/** Token images and metadata files, stored and served by this runner only. */
export function metadataRoutes(app: FastifyInstance, ctx: RunnerContext): void {
  app.post(
    "/api/v1/metadata/images",
    // Base64 takes a third more than the image.
    { bodyLimit: Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 1024 },
    (request) => {
      const { data } = Image.parse(request.body);
      return { image: ctx.metadata.saveImage(Buffer.from(data, "base64")) };
    },
  );

  // Public, like any token's metadata: wallets and explorers on this machine read it.
  app.get<{ Params: { file: string } }>(
    "/meta/:file",
    { config: { public: true } },
    async (request, reply) => {
      const found = ctx.metadata.read(request.params.file);
      if (found === undefined) {
        return reply.status(404).send({ error: "Not found." });
      }
      return reply
        .header("content-type", found.type)
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "public, max-age=31536000, immutable")
        .send(found.data);
    },
  );
}
