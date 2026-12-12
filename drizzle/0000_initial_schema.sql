CREATE TABLE "game_events" (
	"id" text PRIMARY KEY NOT NULL,
	"match_id" text NOT NULL,
	"round_id" text,
	"event_type" text NOT NULL,
	"event_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "game_rounds" (
	"id" text PRIMARY KEY NOT NULL,
	"match_id" text NOT NULL,
	"round_number" integer NOT NULL,
	"game_phase" text NOT NULL,
	"selection_deadline" bigint,
	"phase_deadline" bigint,
	"raja_user_id" text,
	"police_user_id" text,
	"selected_user_id" text,
	"actual_chor_user_id" text,
	"guess_correct" boolean,
	"scored_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "game_rounds_round_number_chk" CHECK ("game_rounds"."round_number" >= 1),
	CONSTRAINT "game_rounds_phase_chk" CHECK ("game_rounds"."game_phase" in ('WAITING', 'READY', 'CARD_SELECTION', 'RAJA_REVEAL', 'POLICE_REVEAL', 'POLICE_GUESS', 'RESULT_REVEAL', 'SCOREBOARD', 'NEXT_ROUND', 'COMPLETED'))
);
--> statement-breakpoint
CREATE TABLE "match_players" (
	"id" text PRIMARY KEY NOT NULL,
	"match_id" text NOT NULL,
	"user_id" text NOT NULL,
	"display_name" text NOT NULL,
	"avatar_url" text DEFAULT '' NOT NULL,
	"total_score" integer DEFAULT 0 NOT NULL,
	"final_rank" integer,
	CONSTRAINT "match_players_total_score_chk" CHECK ("match_players"."total_score" >= 0),
	CONSTRAINT "match_players_final_rank_chk" CHECK ("match_players"."final_rank" is null or "match_players"."final_rank" >= 1)
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" text PRIMARY KEY NOT NULL,
	"room_id" text NOT NULL,
	"room_code" text NOT NULL,
	"status" text NOT NULL,
	"current_round" integer DEFAULT 0 NOT NULL,
	"total_rounds" integer NOT NULL,
	"play_again_votes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "matches_status_chk" CHECK ("matches"."status" in ('IN_PROGRESS', 'COMPLETED')),
	CONSTRAINT "matches_current_round_chk" CHECK ("matches"."current_round" >= 0),
	CONSTRAINT "matches_total_rounds_chk" CHECK ("matches"."total_rounds" between 1 and 500)
);
--> statement-breakpoint
CREATE TABLE "password_resets" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"expires_at" bigint NOT NULL,
	"used" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "password_resets_token_hash_sha256_chk" CHECK (char_length("password_resets"."token_hash") = 64 and "password_resets"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "room_members" (
	"id" text PRIMARY KEY NOT NULL,
	"room_id" text NOT NULL,
	"user_id" text NOT NULL,
	"display_name" text NOT NULL,
	"avatar_url" text DEFAULT '' NOT NULL,
	"is_ready" boolean DEFAULT false NOT NULL,
	"membership_status" text NOT NULL,
	"connected" boolean DEFAULT false NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"left_at" timestamp with time zone,
	CONSTRAINT "room_members_status_chk" CHECK ("room_members"."membership_status" in ('ACTIVE', 'DISCONNECTED', 'LEFT'))
);
--> statement-breakpoint
CREATE TABLE "rooms" (
	"id" text PRIMARY KEY NOT NULL,
	"room_code" text NOT NULL,
	"invitation_token_hash" text NOT NULL,
	"invite_token_encrypted" text NOT NULL,
	"host_user_id" text NOT NULL,
	"max_players" integer NOT NULL,
	"total_rounds" integer NOT NULL,
	"room_status" text NOT NULL,
	"active_match_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rooms_max_players_chk" CHECK ("rooms"."max_players" between 4 and 6),
	CONSTRAINT "rooms_total_rounds_chk" CHECK ("rooms"."total_rounds" between 1 and 500),
	CONSTRAINT "rooms_room_status_chk" CHECK ("rooms"."room_status" in ('WAITING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'))
);
--> statement-breakpoint
CREATE TABLE "round_card_slots" (
	"round_id" text NOT NULL,
	"slot_index" integer NOT NULL,
	"role" text NOT NULL,
	"claimed_by_user_id" text,
	"auto_assigned" boolean DEFAULT false NOT NULL,
	CONSTRAINT "round_card_slots_pk" PRIMARY KEY("round_id","slot_index"),
	CONSTRAINT "round_card_slots_slot_index_chk" CHECK ("round_card_slots"."slot_index" between 0 and 5),
	CONSTRAINT "round_card_slots_role_chk" CHECK ("round_card_slots"."role" in ('RAJA', 'RANI', 'POLICE', 'CHOR', 'MANTRI', 'SHIPAYI'))
);
--> statement-breakpoint
CREATE TABLE "round_roles" (
	"round_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"points_awarded" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "round_roles_pk" PRIMARY KEY("round_id","user_id"),
	CONSTRAINT "round_roles_role_chk" CHECK ("round_roles"."role" in ('RAJA', 'RANI', 'POLICE', 'CHOR', 'MANTRI', 'SHIPAYI')),
	CONSTRAINT "round_roles_points_chk" CHECK ("round_roles"."points_awarded" >= 0)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"email" text NOT NULL,
	"password_hash" text,
	"google_id" text,
	"avatar_url" text DEFAULT '' NOT NULL,
	"provider" text NOT NULL,
	"sound_enabled" boolean DEFAULT true NOT NULL,
	"sound_volume" double precision DEFAULT 0.65 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_provider_chk" CHECK ("users"."provider" in ('google', 'password')),
	CONSTRAINT "users_sound_volume_chk" CHECK ("users"."sound_volume" >= 0 and "users"."sound_volume" <= 1)
);
--> statement-breakpoint
ALTER TABLE "game_events" ADD CONSTRAINT "game_events_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_events" ADD CONSTRAINT "game_events_round_id_game_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."game_rounds"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_rounds" ADD CONSTRAINT "game_rounds_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_rounds" ADD CONSTRAINT "game_rounds_raja_user_id_users_id_fk" FOREIGN KEY ("raja_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_rounds" ADD CONSTRAINT "game_rounds_police_user_id_users_id_fk" FOREIGN KEY ("police_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_rounds" ADD CONSTRAINT "game_rounds_selected_user_id_users_id_fk" FOREIGN KEY ("selected_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_rounds" ADD CONSTRAINT "game_rounds_actual_chor_user_id_users_id_fk" FOREIGN KEY ("actual_chor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_players" ADD CONSTRAINT "match_players_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_players" ADD CONSTRAINT "match_players_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_members" ADD CONSTRAINT "room_members_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_members" ADD CONSTRAINT "room_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_host_user_id_users_id_fk" FOREIGN KEY ("host_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_active_match_id_matches_id_fk" FOREIGN KEY ("active_match_id") REFERENCES "public"."matches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "round_card_slots" ADD CONSTRAINT "round_card_slots_round_id_game_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."game_rounds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "round_card_slots" ADD CONSTRAINT "round_card_slots_claimed_by_user_id_users_id_fk" FOREIGN KEY ("claimed_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "round_roles" ADD CONSTRAINT "round_roles_round_id_game_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."game_rounds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "round_roles" ADD CONSTRAINT "round_roles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "game_events_match_created_idx" ON "game_events" USING btree ("match_id","created_at");--> statement-breakpoint
CREATE INDEX "game_events_round_id_idx" ON "game_events" USING btree ("round_id");--> statement-breakpoint
CREATE UNIQUE INDEX "game_rounds_match_round_uidx" ON "game_rounds" USING btree ("match_id","round_number");--> statement-breakpoint
CREATE INDEX "game_rounds_phase_deadline_idx" ON "game_rounds" USING btree ("game_phase","phase_deadline");--> statement-breakpoint
CREATE INDEX "game_rounds_selection_deadline_idx" ON "game_rounds" USING btree ("game_phase","selection_deadline");--> statement-breakpoint
CREATE UNIQUE INDEX "match_players_match_user_uidx" ON "match_players" USING btree ("match_id","user_id");--> statement-breakpoint
CREATE INDEX "match_players_user_id_idx" ON "match_players" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "match_players_match_score_idx" ON "match_players" USING btree ("match_id","total_score");--> statement-breakpoint
CREATE INDEX "matches_room_id_idx" ON "matches" USING btree ("room_id");--> statement-breakpoint
CREATE INDEX "matches_status_idx" ON "matches" USING btree ("status");--> statement-breakpoint
CREATE INDEX "matches_started_at_idx" ON "matches" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "password_resets_user_id_idx" ON "password_resets" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "password_resets_expires_at_idx" ON "password_resets" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "room_members_room_user_uidx" ON "room_members" USING btree ("room_id","user_id");--> statement-breakpoint
CREATE INDEX "room_members_user_status_idx" ON "room_members" USING btree ("user_id","membership_status");--> statement-breakpoint
CREATE INDEX "room_members_room_status_idx" ON "room_members" USING btree ("room_id","membership_status");--> statement-breakpoint
CREATE UNIQUE INDEX "rooms_room_code_uidx" ON "rooms" USING btree ("room_code");--> statement-breakpoint
CREATE UNIQUE INDEX "rooms_invitation_token_hash_uidx" ON "rooms" USING btree ("invitation_token_hash");--> statement-breakpoint
CREATE INDEX "rooms_host_user_id_idx" ON "rooms" USING btree ("host_user_id");--> statement-breakpoint
CREATE INDEX "rooms_status_updated_idx" ON "rooms" USING btree ("room_status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "round_card_slots_round_role_uidx" ON "round_card_slots" USING btree ("round_id","role");--> statement-breakpoint
CREATE UNIQUE INDEX "round_card_slots_round_claimer_uidx" ON "round_card_slots" USING btree ("round_id","claimed_by_user_id") WHERE "round_card_slots"."claimed_by_user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "round_roles_round_role_uidx" ON "round_roles" USING btree ("round_id","role");--> statement-breakpoint
CREATE INDEX "round_roles_user_id_idx" ON "round_roles" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_lower_uidx" ON "users" USING btree (lower("email"));--> statement-breakpoint
CREATE UNIQUE INDEX "users_google_id_uidx" ON "users" USING btree ("google_id") WHERE "users"."google_id" is not null;