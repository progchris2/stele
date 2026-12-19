import { ConfigService } from "stele-core";
import { DatabaseService } from "stele-database";
import { describe, expect, it, vi, type TestContext } from "vitest";
import { Column, Entity, EntityRepository, Relation } from "../src";

const engines = [
  ["sqlite", "sqlite://:memory:"],
  ["postgres", process.env.STELE_TEST_POSTGRES_URL],
  ["mysql", process.env.STELE_TEST_MYSQL_URL],
] as const;

for (const [dialect, url] of engines) {
  if (!url) continue;
  describe("Relation loading on " + dialect, () => {
    async function setup({ onTestFinished }: TestContext) {
      const suffix = crypto.randomUUID().replaceAll("-", "");
      const loaded = vi.fn<() => void>();
      class User extends Entity {
        static readonly table = "users_" + suffix;
        static readonly hooks = { afterLoad: loaded };
        static readonly columns = {
          code: Column.string(10).name("user_code").primary(),
          name: Column.string(),
        };
        static readonly relations = {
          posts: Relation.hasMany(() => Post, "authorCode"),
          profile: Relation.hasOne(() => Profile, "userCode"),
        };
        declare code: string;
        declare name: string;
        declare posts?: Post[];
        declare profile?: Profile | null;
        display() {
          return this.name.toUpperCase();
        }
      }
      class Post extends Entity {
        static readonly table = "posts_" + suffix;
        static readonly columns = {
          id: Column.integer().primary(),
          authorCode: Column.string(10).name("author_code").nullable(),
        };
        static readonly relations = {
          author: Relation.belongsTo(() => User, "authorCode"),
          comments: Relation.hasMany(() => Comment, "postId"),
        };
        declare id: number;
        declare authorCode: string | null;
        declare author?: User | null;
        declare comments?: Comment[];
      }
      class Comment extends Entity {
        static readonly table = "comments_" + suffix;
        static readonly columns = {
          id: Column.integer().primary(),
          postId: Column.integer().name("post_id"),
        };
        declare id: number;
        declare postId: number;
      }
      class Profile extends Entity {
        static readonly table = "profiles_" + suffix;
        static readonly columns = {
          id: Column.integer().primary(),
          userCode: Column.string(10).name("user_code"),
        };
        declare id: number;
        declare userCode: string;
      }
      class Users extends EntityRepository<User> {
        readonly entity = User;
        byName(name: string) {
          return this.findOneBy({ name }, { with: ["posts.comments"] });
        }
      }
      class Posts extends EntityRepository<Post> {
        readonly entity = Post;
      }
      const db = new DatabaseService(new ConfigService({ DATABASE_URL: url }));
      await db.start();
      onTestFinished(async () => {
        try {
          for (const model of [Profile, Comment, Post, User])
            await db.query(`DROP TABLE IF EXISTS ${model.table}`);
        } finally {
          await db.stop();
        }
      });
      await db.query(
        `CREATE TABLE ${User.table} (user_code VARCHAR(10) PRIMARY KEY, name VARCHAR(50))`,
      );
      await db.query(
        `CREATE TABLE ${Post.table} (id INTEGER PRIMARY KEY, author_code VARCHAR(10))`,
      );
      await db.query(
        `CREATE TABLE ${Comment.table} (id INTEGER PRIMARY KEY, post_id INTEGER)`,
      );
      await db.query(
        `CREATE TABLE ${Profile.table} (id INTEGER PRIMARY KEY, user_code VARCHAR(10))`,
      );
      await db.table(User.table).insert([
        { user_code: "a", name: "Ada" },
        { user_code: "b", name: "Ben" },
        { user_code: "c", name: "Cleo" },
      ]);
      await db.table(Post.table).insert([
        { id: 1, author_code: "a" },
        { id: 2, author_code: "a" },
        { id: 3, author_code: "b" },
        { id: 4, author_code: null },
        { id: 5, author_code: "missing" },
      ]);
      await db.table(Comment.table).insert([
        { id: 1, post_id: 1 },
        { id: 2, post_id: 3 },
      ]);
      await db.table(Profile.table).insert({ id: 1, user_code: "b" });
      const queries = vi.spyOn(db, "query");
      return {
        db,
        loaded,
        queries,
        users: new Users(db),
        posts: new Posts(db),
        User,
        Post,
        Comment,
        Profile,
      };
    }

    if (dialect === "mysql") {
      it("uses each target column's collation, preserving order and shared instances", async (context) => {
        const { db, Post, Profile, User, users, posts, queries, loaded } =
          await setup(context);
        for (const [table, column] of [
          [User.table, "user_code"],
          [Post.table, "author_code"],
          [Profile.table, "user_code"],
        ] as const)
          await db.query(
            `ALTER TABLE ${table} MODIFY ${column} VARCHAR(10) COLLATE utf8mb4_0900_ai_ci`,
          );
        await db
          .table(User.table)
          .insert({ user_code: "Stèle", name: "Chris" });
        await db.table(Post.table).insert([
          { id: 7, author_code: "STELE" },
          { id: 6, author_code: "stele" },
          { id: 8, author_code: "Stèle" },
        ]);
        await db.table(Profile.table).insert({ id: 2, user_code: "stele" });
        queries.mockClear();
        const list = await users.findAll({ with: ["posts.author", "profile"] });
        expect(queries).toHaveBeenCalledTimes(4);
        const user = list.find((u) => u.code === "Stèle")!;
        expect(user.posts?.map((p) => p.id)).toEqual([6, 7, 8]);
        expect(user.profile?.id).toBe(2);
        const author = user.posts![0]!.author;
        expect(author?.code).toBe("Stèle");
        expect(user.posts!.every((p) => p.author === author)).toBe(true);
        expect(loaded).toHaveBeenCalledTimes(7); // four parents, three distinct authors
        const variant = Object.assign(new User(), { code: "STELE" });
        await users.load([user, variant], "posts");
        expect(variant.posts?.map((p) => p.id)).toEqual([6, 7, 8]);
        expect(variant.posts?.[0]).toBe(user.posts?.[0]);
        await db.table(Profile.table).insert({ id: 3, user_code: "STÈLE" });
        await expect(users.load(user, "profile")).rejects.toThrow("hasOne");
        expect(user.profile?.id).toBe(2);
        await db.query(
          `ALTER TABLE ${Profile.table} MODIFY user_code VARCHAR(10) COLLATE utf8mb4_0900_as_cs`,
        );
        await db.query(
          `ALTER TABLE ${Post.table} MODIFY author_code VARCHAR(10) COLLATE utf8mb4_bin`,
        );
        await users.load(list, "posts", "profile");
        expect(user.profile).toBeNull();
        expect(user.posts?.map((p) => p.id)).toEqual([8]);
        expect(
          (await posts.findById(6, { with: ["author"] }))?.author?.code,
        ).toBe("Stèle");
      });

      it("can use a foreign key index for the batched lookup", async (context) => {
        const { db, Post, users, queries } = await setup(context);
        await db.query(
          `ALTER TABLE ${Post.table} MODIFY author_code VARCHAR(10) COLLATE utf8mb4_0900_ai_ci, ADD INDEX lookup_author (author_code)`,
        );
        await db.table(Post.table).insert(
          Array.from({ length: 1000 }, (_, i) => ({
            id: i + 10,
            author_code: "other" + i,
          })),
        );
        queries.mockClear();
        await users.findAll({ with: ["posts"] });
        const [sql, parameters] = queries.mock.calls[1]!;
        const { rows } = await db.query("EXPLAIN " + sql, parameters);
        expect(rows).toContainEqual(
          expect.objectContaining({ key: "lookup_author", type: "ref" }),
        );
      });

      it("matches edited keys across batches and hydrates each inverse target once", async (context) => {
        const { db, User, Post, posts, queries, loaded } = await setup(context);
        await db.query(
          `ALTER TABLE ${User.table} MODIFY user_code VARCHAR(10) COLLATE utf8mb4_general_ci`,
        );
        const list = Array.from({ length: 501 }, (_, i) =>
          Object.assign(new Post(), { id: i, authorCode: "key" + i }),
        );
        list[0]!.authorCode = "À";
        list[1]!.authorCode = "O'Neil";
        list[500]!.authorCode = "a ";
        queries.mockClear();
        await posts.load(list, "author.posts");
        expect(queries.mock.calls.map((call) => call[1]?.length)).toEqual([
          500, 1, 1,
        ]);
        expect(queries.mock.calls[0]?.[0]).not.toContain("O'Neil");
        expect(list[0]!.author?.posts?.map((p) => p.id)).toEqual([1, 2]);
        expect(list[500]!.author).toBe(list[0]!.author);
        expect(list[1]!.author).toBeNull();
        expect(loaded).toHaveBeenCalledTimes(1);
      });
    }

    it("batches each distinct path and populates real instances without implicit inverse loads", async (context) => {
      const { users, Post, Comment, Profile, queries } = await setup(context);
      const list = await users.findAll({
        with: ["posts", "posts.comments", "profile", "posts.comments"],
      });
      expect(queries).toHaveBeenCalledTimes(4);
      const ada = list.find((u) => u.code === "a")!;
      const ben = list.find((u) => u.code === "b")!;
      expect(ada.posts?.map((p) => p.id)).toEqual([1, 2]);
      expect(ada.posts?.[0]).toBeInstanceOf(Post);
      expect(ada.posts?.[0]?.author).toBeUndefined();
      expect(ada.posts?.[0]?.comments?.[0]).toBeInstanceOf(Comment);
      expect(ada.posts?.[1]?.comments).toEqual([]);
      expect(ada.profile).toBeNull();
      expect(ben.profile).toBeInstanceOf(Profile);
      expect(ben.posts?.[0]?.comments?.[0]?.id).toBe(2);
      expect(list.find((u) => u.code === "c")?.posts).toEqual([]);
      expect((await users.byName("Ada"))?.posts?.[0]?.comments?.[0]?.id).toBe(
        1,
      );
    });

    it("deduplicates inverse keys, handles null or missing targets and stops at explicit paths", async (context) => {
      const { posts, queries, User } = await setup(context);
      const list = await posts.findAll({ with: ["author.posts"] });
      expect(queries).toHaveBeenCalledTimes(3);
      expect(queries.mock.calls[1]?.[1]).toHaveLength(3);
      const author = list.find((p) => p.id === 1)?.author;
      expect(author).toBeInstanceOf(User);
      expect(author?.display()).toBe("ADA");
      expect(author?.posts).toHaveLength(2);
      expect(author?.posts?.[0]?.author).toBeUndefined();
      expect(list.find((p) => p.id === 2)?.author?.code).toBe("a");
      expect(list.find((p) => p.id === 4)?.author).toBeNull();
      expect(list.find((p) => p.id === 5)?.author).toBeNull();
      queries.mockClear();
      expect(
        await posts.findBy({ authorCode: null }, { with: ["author"] }),
      ).toMatchObject([{ author: null }]);
      expect(queries).toHaveBeenCalledTimes(1);
    });

    it("loads existing entities together, leaves writes separate and skips empty branches", async (context) => {
      const { users, queries, posts } = await setup(context);
      const list = await users.findAll();
      expect(list[0]?.posts).toBeUndefined();
      expect(await users.load(list, "posts")).toBe(list);
      expect(queries).toHaveBeenCalledTimes(2);
      const ada = list.find((u) => u.code === "a")!;
      ada.name = "Ada Lovelace";
      ada.posts![0]!.authorCode = "b";
      expect((await users.save(ada)).name).toBe(ada.name);
      expect((await posts.findById(1))?.authorCode).toBe("a");
      queries.mockClear();
      expect(await users.load(ada, "posts", "posts.comments")).toBe(ada);
      expect(ada.posts?.[0]?.comments).toHaveLength(1);
      expect(queries).toHaveBeenCalledTimes(2);
      queries.mockClear();
      await users.load([], "posts");
      expect(
        await users.findById("missing", { with: ["posts"] }),
      ).toBeUndefined();
      expect(queries).toHaveBeenCalledTimes(1);
      queries.mockClear();
      expect(
        (await users.findById("c", { with: ["posts.comments"] }))?.posts,
      ).toEqual([]);
      expect(queries).toHaveBeenCalledTimes(2);
    });

    it("paginates parents first, even inside a transaction", async (context) => {
      const { db, users, Post, queries } = await setup(context);
      await expect(
        db.transaction(async (tx) => {
          await tx.table(Post.table).insert({ id: 6, author_code: "a" });
          const page = await users.paginate(1, 1, { with: ["posts"] });
          expect(page.total).toBe(3);
          expect(page.data).toHaveLength(1);
          expect(page.data[0]?.posts?.map((p) => p.id)).toEqual([1, 2, 6]);
          expect(queries).toHaveBeenCalledTimes(3);
          expect(queries.mock.calls[2]?.[1]).toEqual(["a"]);
          throw new Error("cancel");
        }),
      ).rejects.toThrow("cancel");
      expect(
        (await users.findById("a", { with: ["posts"] }))?.posts,
      ).toHaveLength(2);
    });

    it("uses two reads for 100 parents, then splits large sets by distinct key", async (context) => {
      const { db, User, users, queries } = await setup(context);
      const extra = Array.from({ length: 498 }, (_, i) => ({
        user_code: "u" + i,
        name: "User",
      }));
      await db.table(User.table).insert(extra.slice(0, 97));
      queries.mockClear();
      const first = await users.findAll({ with: ["posts"] });
      expect(first).toHaveLength(100);
      expect(queries).toHaveBeenCalledTimes(2);
      expect(queries.mock.calls[1]?.[1]).toHaveLength(100);
      await db.table(User.table).insert(extra.slice(97));
      queries.mockClear();
      const all = await users.findAll({ with: ["posts"] });
      expect(all).toHaveLength(501);
      expect(queries).toHaveBeenCalledTimes(3);
      expect(
        queries.mock.calls.slice(1).map((call) => call[1]?.length),
      ).toEqual([500, 1]);
      expect(all.flatMap((user) => user.posts!)).toHaveLength(3);
    });

    it("validates the full path before querying and rejects ambiguous hasOne rows", async (context) => {
      const { db, users, Profile, queries, Post } = await setup(context);
      // @ts-expect-error A column is not a relation.
      await expect(users.findAll({ with: ["posts.id"] })).rejects.toThrow(
        "Unknown relation",
      );
      // @ts-expect-error Unknown relation.
      await expect(users.load([], "constructor")).rejects.toThrow(
        "Unknown relation",
      );
      // @ts-expect-error A Post cannot be loaded by UserRepository.
      await expect(users.load(new Post(), "posts")).rejects.toThrow(
        "matching entity",
      );
      expect(queries).not.toHaveBeenCalled();
      await db.table(Profile.table).insert({ id: 2, user_code: "b" });
      const ben = (await users.findById("b"))!;
      await expect(users.load(ben, "posts", "profile")).rejects.toThrow(
        "hasOne",
      );
      expect(ben.posts).toBeUndefined();
      expect(ben.profile).toBeUndefined();
    });
  });
}

it("supports finite self-references and rejects incompatible key types", async () => {
  class Folder extends Entity {
    static readonly table = "folders";
    static readonly columns = {
      id: Column.integer().primary(),
      parentId: Column.integer().nullable().name("parent_id"),
      title: Column.string(),
    };
    static readonly relations = {
      children: Relation.hasMany(() => Folder, "parentId"),
      parent: Relation.belongsTo(() => Folder, "parentId"),
      invalid: Relation.hasOne(() => Folder, "title"),
    };
    declare id: number;
    declare parentId: number | null;
    declare title: string;
    declare children?: Folder[];
    declare parent?: Folder | null;
  }
  class Folders extends EntityRepository<Folder> {
    readonly entity = Folder;
  }
  const db = new DatabaseService(
    new ConfigService({ DATABASE_URL: "sqlite://:memory:" }),
  );
  await db.start();
  try {
    await db.query(
      "CREATE TABLE folders (id INTEGER PRIMARY KEY, parent_id INTEGER, title TEXT)",
    );
    await db.table("folders").insert([
      { id: 0, parent_id: null, title: "root" },
      { id: 1, parent_id: 0, title: "child" },
      { id: 2, parent_id: 1, title: "leaf" },
    ]);
    const folders = new Folders(db);
    const queries = vi.spyOn(db, "query");
    await expect(folders.findAll({ with: ["invalid"] })).rejects.toThrow(
      "Incompatible keys",
    );
    expect(queries).not.toHaveBeenCalled();
    const root = await folders.findById(0, {
      with: ["children.children", "children.parent"],
    });
    expect(root?.children?.[0]?.parent?.id).toBe(0);
    expect(root?.children?.[0]?.children?.[0]?.title).toBe("leaf");
    expect(root?.children?.[0]?.parent?.children).toBeUndefined();
    expect(queries).toHaveBeenCalledTimes(4);
  } finally {
    await db.stop();
  }
});
