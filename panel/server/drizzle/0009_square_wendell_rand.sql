ALTER TABLE "exits" ADD COLUMN "agent_node_id" uuid;--> statement-breakpoint
ALTER TABLE "nodes" ADD COLUMN "role" text DEFAULT 'bridge' NOT NULL;--> statement-breakpoint
ALTER TABLE "exits" ADD CONSTRAINT "exits_agent_node_id_nodes_id_fk" FOREIGN KEY ("agent_node_id") REFERENCES "public"."nodes"("id") ON DELETE set null ON UPDATE no action;