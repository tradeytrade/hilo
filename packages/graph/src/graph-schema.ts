import { z } from "zod";
import { CHAIN_KEYS } from "./chains";
import { PIN_TYPES, isDataPinType } from "./pin-types";
import { CURRENT_SCHEMA_VERSION } from "./schema-version";

const IdSchema = z.string().min(1).max(128);
const JsonObjectSchema = z.record(z.string(), z.json());

const PointSchema = z.object({ x: z.number(), y: z.number() });

export const GraphNodeSchema = z.object({
  id: IdSchema,
  type: z.string().min(1),
  position: PointSchema,
  config: JsonObjectSchema.default({}),
  literals: JsonObjectSchema.default({}),
  /** Presentation only; the engine ignores it. */
  ui: JsonObjectSchema.optional(),
});
export type GraphNode = z.infer<typeof GraphNodeSchema>;

const EndpointSchema = z.object({ node: IdSchema, pin: z.string().min(1) });

export const GraphEdgeSchema = z.object({ id: IdSchema, from: EndpointSchema, to: EndpointSchema });
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;

export const GraphCommentSchema = z.object({
  id: IdSchema,
  rect: PointSchema.extend({ w: z.number().positive(), h: z.number().positive() }),
  text: z.string(),
  color: z.string(),
});

export const DataPinTypeSchema = z.enum(PIN_TYPES.filter(isDataPinType));

export const GraphVariableSchema = z.object({ name: z.string().min(1), type: DataPinTypeSchema });

export const GraphSchema = z.object({
  schemaVersion: z.literal(CURRENT_SCHEMA_VERSION),
  id: IdSchema,
  name: z.string().min(1),
  settings: z.object({
    requireConfirmation: z.boolean().default(true),
    chainDefault: z.enum(CHAIN_KEYS).default("base-sepolia"),
  }),
  nodes: z.array(GraphNodeSchema),
  edges: z.array(GraphEdgeSchema),
  comments: z.array(GraphCommentSchema).default([]),
  variables: z.array(GraphVariableSchema).default([]),
});
export type Graph = z.infer<typeof GraphSchema>;
/** A graph as written in JSON or in code, before defaults are applied. */
export type GraphInput = z.input<typeof GraphSchema>;
