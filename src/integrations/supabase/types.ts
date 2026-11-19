export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      workspace_members: {
        Row: {
          created_at: string;
          role: Database["public"]["Enums"]["workspace_role"];
          user_id: string;
          workspace_id: string;
        };
        Insert: {
          created_at?: string;
          role?: Database["public"]["Enums"]["workspace_role"];
          user_id: string;
          workspace_id: string;
        };
        Update: {
          created_at?: string;
          role?: Database["public"]["Enums"]["workspace_role"];
          user_id?: string;
          workspace_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workspace_members_workspace_id_fkey";
            columns: ["workspace_id"];
            isOneToOne: false;
            referencedRelation: "workspaces";
            referencedColumns: ["id"];
          },
        ];
      };
      workspaces: {
        Row: {
          created_at: string;
          created_by: string;
          id: string;
          logo_url: string | null;
          name: string;
          onboarding_completed_at: string | null;
          timezone: string;
        };
        Insert: {
          created_at?: string;
          created_by?: string;
          id?: string;
          logo_url?: string | null;
          name: string;
          onboarding_completed_at?: string | null;
          timezone?: string;
        };
        Update: {
          created_at?: string;
          created_by?: string;
          id?: string;
          logo_url?: string | null;
          name?: string;
          onboarding_completed_at?: string | null;
          timezone?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      create_workspace_with_owner: {
        Args: { p_load_demo_data?: boolean; p_workspace_name: string };
        Returns: string;
      };
      is_workspace_member: { Args: { _workspace_id: string }; Returns: boolean };
      is_workspace_owner: { Args: { _workspace_id: string }; Returns: boolean };
      is_workspace_writer: { Args: { _workspace_id: string }; Returns: boolean };
    };
    Enums: {
      workspace_role: "owner" | "member" | "viewer";
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
  tracking: {
    Tables: {
      account_snapshots: {
        Row: {
          account_id: string;
          captured_at: string;
          followers: number | null;
          following: number | null;
          id: number;
          inserted_at: string;
          likes_total: number | null;
          post_count: number | null;
          source: Database["tracking"]["Enums"]["data_source"];
          workspace_id: string;
        };
        Insert: {
          account_id: string;
          captured_at: string;
          followers?: number | null;
          following?: number | null;
          id?: never;
          inserted_at?: string;
          likes_total?: number | null;
          post_count?: number | null;
          source: Database["tracking"]["Enums"]["data_source"];
          workspace_id: string;
        };
        Update: {
          account_id?: string;
          captured_at?: string;
          followers?: number | null;
          following?: number | null;
          id?: never;
          inserted_at?: string;
          likes_total?: number | null;
          post_count?: number | null;
          source?: Database["tracking"]["Enums"]["data_source"];
          workspace_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "account_snapshots_workspace_id_account_id_fkey";
            columns: ["workspace_id", "account_id"];
            isOneToOne: false;
            referencedRelation: "creator_accounts";
            referencedColumns: ["workspace_id", "id"];
          },
        ];
      };
      collection_accounts: {
        Row: {
          account_id: string;
          added_at: string;
          collection_id: string;
          removed_at: string | null;
          workspace_id: string;
        };
        Insert: {
          account_id: string;
          added_at?: string;
          collection_id: string;
          removed_at?: string | null;
          workspace_id: string;
        };
        Update: {
          account_id?: string;
          added_at?: string;
          collection_id?: string;
          removed_at?: string | null;
          workspace_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "collection_accounts_workspace_id_account_id_fkey";
            columns: ["workspace_id", "account_id"];
            isOneToOne: false;
            referencedRelation: "creator_accounts";
            referencedColumns: ["workspace_id", "id"];
          },
          {
            foreignKeyName: "collection_accounts_workspace_id_collection_id_fkey";
            columns: ["workspace_id", "collection_id"];
            isOneToOne: false;
            referencedRelation: "collections";
            referencedColumns: ["workspace_id", "id"];
          },
        ];
      };
      collection_items: {
        Row: {
          added_at: string;
          collection_id: string;
          removed_at: string | null;
          video_id: string;
          workspace_id: string;
        };
        Insert: {
          added_at?: string;
          collection_id: string;
          removed_at?: string | null;
          video_id: string;
          workspace_id: string;
        };
        Update: {
          added_at?: string;
          collection_id?: string;
          removed_at?: string | null;
          video_id?: string;
          workspace_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "collection_items_workspace_id_collection_id_fkey";
            columns: ["workspace_id", "collection_id"];
            isOneToOne: false;
            referencedRelation: "collections";
            referencedColumns: ["workspace_id", "id"];
          },
          {
            foreignKeyName: "collection_items_workspace_id_video_id_fkey";
            columns: ["workspace_id", "video_id"];
            isOneToOne: false;
            referencedRelation: "videos";
            referencedColumns: ["workspace_id", "id"];
          },
        ];
      };
      collections: {
        Row: {
          created_at: string;
          deleted_at: string | null;
          id: string;
          name: string;
          updated_at: string;
          workspace_id: string;
        };
        Insert: {
          created_at?: string;
          deleted_at?: string | null;
          id?: string;
          name: string;
          updated_at?: string;
          workspace_id: string;
        };
        Update: {
          created_at?: string;
          deleted_at?: string | null;
          id?: string;
          name?: string;
          updated_at?: string;
          workspace_id?: string;
        };
        Relationships: [];
      };
      creator_accounts: {
        Row: {
          created_at: string;
          creator_id: string | null;
          crosspost_checked_at: string | null;
          crosspost_profile_id: string | null;
          crosspost_profile_url: string | null;
          external_id: string | null;
          handle: string;
          id: string;
          paused_reason: string | null;
          platform: Database["tracking"]["Enums"]["platform"];
          source: Database["tracking"]["Enums"]["data_source"];
          status: string;
          tracking_started_at: string;
          updated_at: string;
          views_basis: string;
          views_basis_note: string | null;
          workspace_id: string;
        };
        Insert: {
          created_at?: string;
          creator_id?: string | null;
          crosspost_checked_at?: string | null;
          crosspost_profile_id?: string | null;
          crosspost_profile_url?: string | null;
          external_id?: string | null;
          handle: string;
          id?: string;
          paused_reason?: string | null;
          platform: Database["tracking"]["Enums"]["platform"];
          source?: Database["tracking"]["Enums"]["data_source"];
          status?: string;
          tracking_started_at?: string;
          updated_at?: string;
          views_basis?: string;
          views_basis_note?: string | null;
          workspace_id: string;
        };
        Update: {
          created_at?: string;
          creator_id?: string | null;
          crosspost_checked_at?: string | null;
          crosspost_profile_id?: string | null;
          crosspost_profile_url?: string | null;
          external_id?: string | null;
          handle?: string;
          id?: string;
          paused_reason?: string | null;
          platform?: Database["tracking"]["Enums"]["platform"];
          source?: Database["tracking"]["Enums"]["data_source"];
          status?: string;
          tracking_started_at?: string;
          updated_at?: string;
          views_basis?: string;
          views_basis_note?: string | null;
          workspace_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "creator_accounts_workspace_id_creator_id_fkey";
            columns: ["workspace_id", "creator_id"];
            isOneToOne: false;
            referencedRelation: "creators";
            referencedColumns: ["workspace_id", "id"];
          },
        ];
      };
      creator_groups: {
        Row: {
          bonus_window_days: number;
          created_at: string;
          currency: string;
          id: string;
          milestones: Json;
          name: string;
          posted_on_or_after: string | null;
          updated_at: string;
          workspace_id: string;
        };
        Insert: {
          bonus_window_days?: number;
          created_at?: string;
          currency?: string;
          id?: string;
          milestones?: Json;
          name: string;
          posted_on_or_after?: string | null;
          updated_at?: string;
          workspace_id: string;
        };
        Update: {
          bonus_window_days?: number;
          created_at?: string;
          currency?: string;
          id?: string;
          milestones?: Json;
          name?: string;
          posted_on_or_after?: string | null;
          updated_at?: string;
          workspace_id?: string;
        };
        Relationships: [];
      };
      creators: {
        Row: {
          created_at: string;
          group_id: string | null;
          id: string;
          name: string;
          notes: string | null;
          offboarded_at: string | null;
          pay_terms: Json;
          status: string;
          updated_at: string;
          workspace_id: string;
        };
        Insert: {
          created_at?: string;
          group_id?: string | null;
          id?: string;
          name: string;
          notes?: string | null;
          offboarded_at?: string | null;
          pay_terms?: Json;
          status?: string;
          updated_at?: string;
          workspace_id: string;
        };
        Update: {
          created_at?: string;
          group_id?: string | null;
          id?: string;
          name?: string;
          notes?: string | null;
          offboarded_at?: string | null;
          pay_terms?: Json;
          status?: string;
          updated_at?: string;
          workspace_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "creators_group_fk";
            columns: ["workspace_id", "group_id"];
            isOneToOne: false;
            referencedRelation: "creator_groups";
            referencedColumns: ["workspace_id", "id"];
          },
        ];
      };
      data_changes: {
        Row: {
          changed_at: string;
          weight: number;
          xact: unknown;
        };
        Insert: {
          changed_at?: string;
          weight?: number;
          xact: unknown;
        };
        Update: {
          changed_at?: string;
          weight?: number;
          xact?: unknown;
        };
        Relationships: [];
      };
      org_views_series: {
        Row: {
          comments_gained: number;
          cum_views: number;
          day: string;
          granularity: string;
          inserted_at: string;
          likes_gained: number;
          posts: number;
          saves_gained: number;
          shares_gained: number;
          source: Database["tracking"]["Enums"]["data_source"];
          views_gained: number;
          workspace_id: string;
        };
        Insert: {
          comments_gained: number;
          cum_views: number;
          day: string;
          granularity: string;
          inserted_at?: string;
          likes_gained: number;
          posts: number;
          saves_gained: number;
          shares_gained: number;
          source?: Database["tracking"]["Enums"]["data_source"];
          views_gained: number;
          workspace_id: string;
        };
        Update: {
          comments_gained?: number;
          cum_views?: number;
          day?: string;
          granularity?: string;
          inserted_at?: string;
          likes_gained?: number;
          posts?: number;
          saves_gained?: number;
          shares_gained?: number;
          source?: Database["tracking"]["Enums"]["data_source"];
          views_gained?: number;
          workspace_id?: string;
        };
        Relationships: [];
      };
      payout_lines: {
        Row: {
          amount_cents: number;
          created_at: string;
          creator_id: string;
          id: string;
          kind: string;
          memo: string | null;
          period_id: string;
          rate_cents: number | null;
          video_id: string | null;
          views: number | null;
          workspace_id: string;
        };
        Insert: {
          amount_cents: number;
          created_at?: string;
          creator_id: string;
          id?: string;
          kind: string;
          memo?: string | null;
          period_id: string;
          rate_cents?: number | null;
          video_id?: string | null;
          views?: number | null;
          workspace_id: string;
        };
        Update: {
          amount_cents?: number;
          created_at?: string;
          creator_id?: string;
          id?: string;
          kind?: string;
          memo?: string | null;
          period_id?: string;
          rate_cents?: number | null;
          video_id?: string | null;
          views?: number | null;
          workspace_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payout_lines_workspace_id_creator_id_fkey";
            columns: ["workspace_id", "creator_id"];
            isOneToOne: false;
            referencedRelation: "creators";
            referencedColumns: ["workspace_id", "id"];
          },
          {
            foreignKeyName: "payout_lines_workspace_id_period_id_fkey";
            columns: ["workspace_id", "period_id"];
            isOneToOne: false;
            referencedRelation: "payout_periods";
            referencedColumns: ["workspace_id", "id"];
          },
          {
            foreignKeyName: "payout_lines_workspace_id_video_id_fkey";
            columns: ["workspace_id", "video_id"];
            isOneToOne: false;
            referencedRelation: "videos";
            referencedColumns: ["workspace_id", "id"];
          },
        ];
      };
      payout_periods: {
        Row: {
          created_at: string;
          ends_on: string;
          id: string;
          notes: string | null;
          starts_on: string;
          status: string;
          workspace_id: string;
        };
        Insert: {
          created_at?: string;
          ends_on: string;
          id?: string;
          notes?: string | null;
          starts_on: string;
          status?: string;
          workspace_id: string;
        };
        Update: {
          created_at?: string;
          ends_on?: string;
          id?: string;
          notes?: string | null;
          starts_on?: string;
          status?: string;
          workspace_id?: string;
        };
        Relationships: [];
      };
      snapshot_exclusions: {
        Row: {
          excluded_at: string;
          reason: string;
          snapshot_id: number;
          workspace_id: string;
        };
        Insert: {
          excluded_at?: string;
          reason: string;
          snapshot_id: number;
          workspace_id: string;
        };
        Update: {
          excluded_at?: string;
          reason?: string;
          snapshot_id?: number;
          workspace_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "snapshot_exclusions_snapshot_id_fkey";
            columns: ["snapshot_id"];
            isOneToOne: true;
            referencedRelation: "video_snapshots";
            referencedColumns: ["id"];
          },
        ];
      };
      sync_runs: {
        Row: {
          accounts_seen: number;
          credits_used: number;
          error_count: number;
          errors: Json;
          finished_at: string | null;
          heartbeat_at: string;
          id: number;
          job: string;
          snapshots_written: number;
          source: Database["tracking"]["Enums"]["data_source"] | null;
          started_at: string;
          status: string;
          videos_seen: number;
          workspace_id: string;
        };
        Insert: {
          accounts_seen?: number;
          credits_used?: number;
          error_count?: number;
          errors?: Json;
          finished_at?: string | null;
          heartbeat_at?: string;
          id?: never;
          job: string;
          snapshots_written?: number;
          source?: Database["tracking"]["Enums"]["data_source"] | null;
          started_at?: string;
          status?: string;
          videos_seen?: number;
          workspace_id: string;
        };
        Update: {
          accounts_seen?: number;
          credits_used?: number;
          error_count?: number;
          errors?: Json;
          finished_at?: string | null;
          heartbeat_at?: string;
          id?: never;
          job?: string;
          snapshots_written?: number;
          source?: Database["tracking"]["Enums"]["data_source"] | null;
          started_at?: string;
          status?: string;
          videos_seen?: number;
          workspace_id?: string;
        };
        Relationships: [];
      };
      video_daily: {
        Row: {
          captured_at: string | null;
          comments: number | null;
          comments_gained: number | null;
          computed_at: string;
          day: string;
          likes: number | null;
          likes_gained: number | null;
          method: string;
          saves: number | null;
          saves_gained: number | null;
          shares: number | null;
          shares_gained: number | null;
          snapshot_id: number | null;
          video_id: string;
          views: number | null;
          views_gained: number | null;
          views_ig_only: number | null;
          workspace_id: string;
        };
        Insert: {
          captured_at?: string | null;
          comments?: number | null;
          comments_gained?: number | null;
          computed_at?: string;
          day: string;
          likes?: number | null;
          likes_gained?: number | null;
          method?: string;
          saves?: number | null;
          saves_gained?: number | null;
          shares?: number | null;
          shares_gained?: number | null;
          snapshot_id?: number | null;
          video_id: string;
          views?: number | null;
          views_gained?: number | null;
          views_ig_only?: number | null;
          workspace_id: string;
        };
        Update: {
          captured_at?: string | null;
          comments?: number | null;
          comments_gained?: number | null;
          computed_at?: string;
          day?: string;
          likes?: number | null;
          likes_gained?: number | null;
          method?: string;
          saves?: number | null;
          saves_gained?: number | null;
          shares?: number | null;
          shares_gained?: number | null;
          snapshot_id?: number | null;
          video_id?: string;
          views?: number | null;
          views_gained?: number | null;
          views_ig_only?: number | null;
          workspace_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "video_daily_snapshot_id_fkey";
            columns: ["snapshot_id"];
            isOneToOne: false;
            referencedRelation: "video_snapshots";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "video_daily_workspace_id_video_id_fkey";
            columns: ["workspace_id", "video_id"];
            isOneToOne: false;
            referencedRelation: "videos";
            referencedColumns: ["workspace_id", "id"];
          },
        ];
      };
      video_snapshots: {
        Row: {
          captured_at: string;
          comments: number | null;
          comments_ig_only: number | null;
          id: number;
          inserted_at: string;
          likes: number | null;
          likes_ig_only: number | null;
          payload_hash: string | null;
          reach: number | null;
          saves: number | null;
          shares: number | null;
          source: Database["tracking"]["Enums"]["data_source"];
          video_id: string;
          views: number | null;
          views_ig_only: number | null;
          workspace_id: string;
        };
        Insert: {
          captured_at: string;
          comments?: number | null;
          comments_ig_only?: number | null;
          id?: never;
          inserted_at?: string;
          likes?: number | null;
          likes_ig_only?: number | null;
          payload_hash?: string | null;
          reach?: number | null;
          saves?: number | null;
          shares?: number | null;
          source: Database["tracking"]["Enums"]["data_source"];
          video_id: string;
          views?: number | null;
          views_ig_only?: number | null;
          workspace_id: string;
        };
        Update: {
          captured_at?: string;
          comments?: number | null;
          comments_ig_only?: number | null;
          id?: never;
          inserted_at?: string;
          likes?: number | null;
          likes_ig_only?: number | null;
          payload_hash?: string | null;
          reach?: number | null;
          saves?: number | null;
          shares?: number | null;
          source?: Database["tracking"]["Enums"]["data_source"];
          video_id?: string;
          views?: number | null;
          views_ig_only?: number | null;
          workspace_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "video_snapshots_workspace_id_video_id_fkey";
            columns: ["workspace_id", "video_id"];
            isOneToOne: false;
            referencedRelation: "videos";
            referencedColumns: ["workspace_id", "id"];
          },
        ];
      };
      videos: {
        Row: {
          account_id: string | null;
          caption: string | null;
          created_at: string;
          crosspost_checked_at: string | null;
          crosspost_external_id: string | null;
          duration_seconds: number | null;
          external_id: string;
          first_seen_at: string;
          id: string;
          is_hidden: boolean;
          is_private: boolean;
          is_removed: boolean;
          not_found_at: string | null;
          not_found_count: number;
          platform: Database["tracking"]["Enums"]["platform"];
          public_miss_at: string | null;
          public_miss_reason: string | null;
          restricted_at: string | null;
          restricted_checked_at: string | null;
          restricted_reason: string | null;
          sound: string | null;
          thumbnail_cached_at: string | null;
          thumbnail_path: string | null;
          thumbnail_source_url: string | null;
          tracking_mode: string;
          updated_at: string;
          uploaded_at: string | null;
          url: string;
          vendor_upload_day: string | null;
          workspace_id: string;
        };
        Insert: {
          account_id?: string | null;
          caption?: string | null;
          created_at?: string;
          crosspost_checked_at?: string | null;
          crosspost_external_id?: string | null;
          duration_seconds?: number | null;
          external_id: string;
          first_seen_at?: string;
          id?: string;
          is_hidden?: boolean;
          is_private?: boolean;
          is_removed?: boolean;
          not_found_at?: string | null;
          not_found_count?: number;
          platform: Database["tracking"]["Enums"]["platform"];
          public_miss_at?: string | null;
          public_miss_reason?: string | null;
          restricted_at?: string | null;
          restricted_checked_at?: string | null;
          restricted_reason?: string | null;
          sound?: string | null;
          thumbnail_cached_at?: string | null;
          thumbnail_path?: string | null;
          thumbnail_source_url?: string | null;
          tracking_mode?: string;
          updated_at?: string;
          uploaded_at?: string | null;
          url: string;
          vendor_upload_day?: string | null;
          workspace_id: string;
        };
        Update: {
          account_id?: string | null;
          caption?: string | null;
          created_at?: string;
          crosspost_checked_at?: string | null;
          crosspost_external_id?: string | null;
          duration_seconds?: number | null;
          external_id?: string;
          first_seen_at?: string;
          id?: string;
          is_hidden?: boolean;
          is_private?: boolean;
          is_removed?: boolean;
          not_found_at?: string | null;
          not_found_count?: number;
          platform?: Database["tracking"]["Enums"]["platform"];
          public_miss_at?: string | null;
          public_miss_reason?: string | null;
          restricted_at?: string | null;
          restricted_checked_at?: string | null;
          restricted_reason?: string | null;
          sound?: string | null;
          thumbnail_cached_at?: string | null;
          thumbnail_path?: string | null;
          thumbnail_source_url?: string | null;
          tracking_mode?: string;
          updated_at?: string;
          uploaded_at?: string | null;
          url?: string;
          vendor_upload_day?: string | null;
          workspace_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "videos_workspace_id_account_id_fkey";
            columns: ["workspace_id", "account_id"];
            isOneToOne: false;
            referencedRelation: "creator_accounts";
            referencedColumns: ["workspace_id", "id"];
          },
        ];
      };
    };
    Views: {
      org_daily: {
        Row: {
          comments_gained: number | null;
          day: string | null;
          likes_gained: number | null;
          platform: Database["tracking"]["Enums"]["platform"] | null;
          videos: number | null;
          views: number | null;
          views_gained: number | null;
          workspace_id: string | null;
        };
        Relationships: [];
      };
    };
    Functions: {
      account_catalog: {
        Args: { p_from?: string; p_to?: string; p_workspace_id: string };
        Returns: {
          followers: number;
          followers_from: number;
          followers_to: number;
          following: number;
          handle: string;
          id: string;
          last_captured_at: string;
          platform: Database["tracking"]["Enums"]["platform"];
          post_count: number;
          status: string;
        }[];
      };
      api_cache_get: {
        Args: { p_key: string; p_workspace_id: string };
        Returns: {
          body: string;
          version: number;
        }[];
      };
      api_cache_lookup: {
        Args: { p_key: string; p_workspace_id: string };
        Returns: {
          body: string;
          stale_body: string;
          stale_version: number;
          version: number;
        }[];
      };
      api_cache_put: {
        Args: {
          p_body: string;
          p_key: string;
          p_version: number;
          p_workspace_id: string;
        };
        Returns: boolean;
      };
      beat_run: { Args: { p_run: string }; Returns: undefined };
      begin_run: {
        Args: { p_dead?: string; p_run: string; p_unregistered_dead?: boolean };
        Returns: number;
      };
      clear_restricted: { Args: { p_video_ids: string[] }; Returns: number };
      compact_data_changes: { Args: never; Returns: number };
      daily_totals: {
        Args: {
          p_from: string;
          p_to: string;
          p_video_ids: string[];
          p_workspace_id: string;
        };
        Returns: {
          comments: number;
          day: string;
          likes: number;
          saves: number;
          shares: number;
          views: number;
        }[];
      };
      daily_totals_shared: {
        Args: {
          p_from: string;
          p_to: string;
          p_video_ids: string[];
          p_workspace_id: string;
        };
        Returns: Json;
      };
      data_version: { Args: never; Returns: number };
      day30_reads_due: {
        Args: {
          p_day: string;
          p_platform: Database["tracking"]["Enums"]["platform"];
          p_workspace_id: string;
        };
        Returns: {
          exact_today: boolean;
          external_id: string;
          paused: boolean;
          read_today: boolean;
          uploaded_at: string;
          video_id: string;
        }[];
      };
      deferring_run: { Args: never; Returns: string };
      delete_collection: {
        Args: { p_collection_id: string };
        Returns: undefined;
      };
      end_dead_run_marks: {
        Args: { p_keep: string; p_legacy: boolean };
        Returns: number;
      };
      end_run_marks: { Args: { p_run: string }; Returns: number };
      finish_run: { Args: { p_run: string }; Returns: number };
      lens_daily_totals: {
        Args: {
          p_from: string;
          p_to: string;
          p_video_ids: string[];
          p_workspace_id: string;
        };
        Returns: {
          comments: number;
          day: string;
          likes: number;
          saves: number;
          shares: number;
          views: number;
        }[];
      };
      lens_daily_totals_shared: {
        Args: {
          p_from: string;
          p_to: string;
          p_video_ids: string[];
          p_workspace_id: string;
        };
        Returns: Json;
      };
      lens_fresh: {
        Args: { p_video_ids: string[]; p_workspace_id: string };
        Returns: {
          has_offset: boolean;
          video_id: string;
        }[];
      };
      lens_offsets: {
        Args: { p_video_ids: string[]; p_workspace_id: string };
        Returns: {
          comments: number;
          likes: number;
          saves: number;
          shares: number;
          video_id: string;
          views: number;
        }[];
      };
      lens_rebased: {
        Args: {
          p_days: string[];
          p_video_ids: string[];
          p_workspace_id: string;
        };
        Returns: {
          comments: number;
          day: string;
          likes: number;
          method: string;
          saves: number;
          shares: number;
          video_id: string;
          views: number;
        }[];
      };
      lens_rebased_any: {
        Args: {
          p_days: string[];
          p_video_ids: string[];
          p_workspace_id: string;
        };
        Returns: {
          comments: number;
          day: string;
          likes: number;
          method: string;
          saves: number;
          shares: number;
          video_id: string;
          views: number;
        }[];
      };
      lens_rebased_stored: {
        Args: {
          p_days: string[];
          p_video_ids: string[];
          p_workspace_id: string;
        };
        Returns: {
          comments: number;
          day: string;
          likes: number;
          method: string;
          saves: number;
          shares: number;
          video_id: string;
          views: number;
        }[];
      };
      lens_refresh: {
        Args: { p_video_ids: string[]; p_workspace_id: string };
        Returns: number;
      };
      lens_refresh_batch: { Args: { p_limit?: number }; Returns: number };
      lens_rows_at: {
        Args: {
          p_days: string[];
          p_video_ids: string[];
          p_workspace_id: string;
        };
        Returns: {
          at_day: string;
          comments: number;
          day: string;
          likes: number;
          method: string;
          saves: number;
          shares: number;
          video_id: string;
          views: number;
        }[];
      };
      lens_rows_at_shared: {
        Args: {
          p_days: string[];
          p_video_ids: string[];
          p_workspace_id: string;
        };
        Returns: Json;
      };
      lens_store_reader: { Args: { p_workspace_id: string }; Returns: boolean };
      lens_stored_totals: {
        Args: {
          p_from: string;
          p_to: string;
          p_video_ids: string[];
          p_workspace_id: string;
        };
        Returns: {
          comments: number;
          day: string;
          likes: number;
          saves: number;
          shares: number;
          views: number;
        }[];
      };
      note_not_found: { Args: { p_video_id: string }; Returns: boolean };
      note_restricted: {
        Args: { p_at: string; p_reason: string; p_video_id: string };
        Returns: undefined;
      };
      own_read_source: {
        Args: { p_source: Database["tracking"]["Enums"]["data_source"] };
        Returns: boolean;
      };
      payout_read_context: {
        Args: { p_video_id: string };
        Returns: {
          basis: string;
          is_ig: boolean;
          platform: Database["tracking"]["Enums"]["platform"];
          prefer_import: boolean;
          restricted: boolean;
          run_from: string;
          run_xacts: number[];
          video_id: string;
          xchecked: string;
          xid: string;
        }[];
      };
      payout_reads: {
        Args: {
          p_basis: string;
          p_is_ig: boolean;
          p_prefer_import: boolean;
          p_run_from: string;
          p_run_xacts: number[];
          p_video_id: string;
          p_xchecked: string;
          p_xid: string;
        };
        Returns: {
          captured_at: string;
          comments: number | null;
          comments_ig_only: number | null;
          id: number;
          inserted_at: string;
          likes: number | null;
          likes_ig_only: number | null;
          payload_hash: string | null;
          reach: number | null;
          saves: number | null;
          shares: number | null;
          source: Database["tracking"]["Enums"]["data_source"];
          video_id: string;
          views: number | null;
          views_ig_only: number | null;
          workspace_id: string;
        }[];
        SetofOptions: {
          from: "*";
          to: "video_snapshots";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      payout_views_at: {
        Args: { p_days: string[]; p_today?: string; p_video_ids: string[] };
        Returns: {
          captured_at: string;
          day: string;
          method: string;
          source: Database["tracking"]["Enums"]["data_source"];
          video_id: string;
          views: number;
        }[];
      };
      pending_run_writes: {
        Args: never;
        Returns: {
          first_at: string;
          xacts: number[];
        }[];
      };
      prune_api_cache: { Args: never; Returns: number };
      removed_videos_probe_due: {
        Args: {
          p_platform: Database["tracking"]["Enums"]["platform"];
          p_workspace_id: string;
        };
        Returns: {
          video_id: string;
        }[];
      };
      rollup_video_daily: {
        Args: { p_today?: string; p_video_id: string };
        Returns: number;
      };
      rollup_workspace_daily: {
        Args: {
          p_today?: string;
          p_video_ids?: string[];
          p_workspace_id: string;
        };
        Returns: number;
      };
      rounded_read_superseded: {
        Args: {
          p_before: string;
          p_platform: Database["tracking"]["Enums"]["platform"];
          p_source: Database["tracking"]["Enums"]["data_source"];
          p_video_id: string;
          p_views: number;
        };
        Returns: boolean;
      };
      rows_at_key: {
        Args: { p_days: string[]; p_video_ids: string[] };
        Returns: string;
      };
      run_base_version: { Args: never; Returns: number };
      run_cache_prefix: { Args: { p_at: string }; Returns: string };
      run_marks_pending: { Args: never; Returns: boolean };
      save_creator: {
        Args: {
          p_account_ids: string[];
          p_creator_id: string;
          p_group_id: string;
          p_move_accounts?: boolean;
          p_name: string;
          p_offboard: boolean;
          p_workspace_id: string;
        };
        Returns: string;
      };
      shared_read_store: {
        Args: {
          p_body: string;
          p_key: string;
          p_version: number;
          p_workspace_id: string;
        };
        Returns: undefined;
      };
      sweep_deferred_marks: { Args: never; Returns: number };
      tiktok_read_rounded: {
        Args: {
          p_platform: Database["tracking"]["Enums"]["platform"];
          p_source: Database["tracking"]["Enums"]["data_source"];
          p_views: number;
        };
        Returns: boolean;
      };
      tracked_workspaces: { Args: never; Returns: string[] };
      video_catalog: {
        Args: { p_workspace_id: string };
        Returns: {
          account_id: string;
          caption: string;
          collection_ids: string[];
          duration_seconds: number;
          first_seen_at: string;
          handle: string;
          id: string;
          is_hidden: boolean;
          is_private: boolean;
          is_removed: boolean;
          last_captured_at: string;
          platform: Database["tracking"]["Enums"]["platform"];
          sound: string;
          thumbnail_path: string;
          thumbnail_source_url: string;
          tracking_mode: string;
          uploaded_at: string;
          url: string;
        }[];
      };
      video_catalog_base: { Args: { p_workspace_id: string }; Returns: Json };
      video_catalog_json: { Args: { p_workspace_id: string }; Returns: Json };
      video_catalog_page: {
        Args: { p_after: string; p_limit: number; p_workspace_id: string };
        Returns: {
          account_id: string;
          caption: string;
          collection_ids: string[];
          duration_seconds: number;
          first_seen_at: string;
          handle: string;
          id: string;
          is_hidden: boolean;
          is_private: boolean;
          is_removed: boolean;
          last_captured_at: string;
          platform: Database["tracking"]["Enums"]["platform"];
          sound: string;
          thumbnail_path: string;
          thumbnail_source_url: string;
          tracking_mode: string;
          uploaded_at: string;
          url: string;
        }[];
      };
      video_catalog_shared: { Args: { p_workspace_id: string }; Returns: Json };
      video_catalog_since: {
        Args: { p_generation: number; p_since: unknown; p_workspace_id: string };
        Returns: Json;
      };
      video_collection_ids: { Args: { p_video_id: string }; Returns: string[] };
      video_own_reads: { Args: { p_workspace_id: string }; Returns: Json };
      video_reads_of: {
        Args: { p_ids: string[]; p_workspace_id: string };
        Returns: Json;
      };
      video_reads_recompute: { Args: { p_ids: string[] }; Returns: undefined };
      video_rows_at: {
        Args: {
          p_days: string[];
          p_video_ids: string[];
          p_workspace_id: string;
        };
        Returns: {
          at_day: string;
          comments: number;
          day: string;
          likes: number;
          method: string;
          saves: number;
          shares: number;
          video_id: string;
          views: number;
          views_ig_only: number;
        }[];
      };
      video_rows_at_shared: {
        Args: {
          p_days: string[];
          p_video_ids: string[];
          p_workspace_id: string;
        };
        Returns: Json;
      };
      videos_without_own_read: {
        Args: {
          p_platform: Database["tracking"]["Enums"]["platform"];
          p_workspace_id: string;
        };
        Returns: {
          video_id: string;
        }[];
      };
    };
    Enums: {
      data_source: "public" | "scrapecreators" | "ig_graph" | "tiktok_display" | "imported";
      platform: "tiktok" | "instagram" | "youtube" | "facebook";
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {
      workspace_role: ["owner", "member", "viewer"],
    },
  },
  tracking: {
    Enums: {
      data_source: ["public", "scrapecreators", "ig_graph", "tiktok_display", "imported"],
      platform: ["tiktok", "instagram", "youtube", "facebook"],
    },
  },
} as const;
