import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import path from "path";
import { fileURLToPath } from "url";
import * as schema from "../app/db/schema";
import {
  UserRole,
  CourseStatus,
  LessonProgressStatus,
  QuestionType,
  TeamMemberRole,
} from "../app/db/schema";
import { calculatePppPrice } from "../app/lib/ppp";
import { backfillEnrollmentCompletions } from "../app/services/enrollmentService";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationsFolder = path.resolve(__dirname, "../drizzle");

const sqlite = new Database("data.db");
sqlite.pragma("journal_mode = WAL");
sqlite.pragma("foreign_keys = ON");

const db = drizzle(sqlite, { schema });

// ─── Helpers ───

// Every timestamp is relative to midnight UTC on the day the seed runs, not to
// the current instant, so two runs on the same day produce identical data while
// the data still covers the 12 months before the run. Generated timestamps are
// strictly before this anchor, so nothing lands in the future.
const SEED_ANCHOR = (() => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
})();

const MINUTES_PER_DAY = 24 * 60;

function minutesAgo(n: number): string {
  return new Date(SEED_ANCHOR - n * 60_000).toISOString();
}

function daysAgo(n: number): string {
  return minutesAgo(n * MINUTES_PER_DAY);
}

// Fixed-seed PRNG (mulberry32) for the generated cohort: varied but identical
// on every run. Never use Math.random in this file.
function createRng(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    /** Integer in [min, max], inclusive. */
    int: (min: number, max: number) =>
      min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T =>
      items[Math.floor(next() * items.length)],
    shuffle: <T>(items: readonly T[]): T[] => {
      const copy = [...items];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    },
  };
}

function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

// ─── Seed Data ───

async function seed() {
  console.log("Seeding database...");

  // Drop and recreate tables for a clean seed
  sqlite.exec(`
    DROP TABLE IF EXISTS comments;
    DROP TABLE IF EXISTS course_ratings;
    DROP TABLE IF EXISTS video_watch_events;
    DROP TABLE IF EXISTS quiz_answers;
    DROP TABLE IF EXISTS quiz_attempts;
    DROP TABLE IF EXISTS quiz_options;
    DROP TABLE IF EXISTS quiz_questions;
    DROP TABLE IF EXISTS quizzes;
    DROP TABLE IF EXISTS lesson_progress;
    DROP TABLE IF EXISTS coupons;
    DROP TABLE IF EXISTS team_members;
    DROP TABLE IF EXISTS teams;
    DROP TABLE IF EXISTS purchases;
    DROP TABLE IF EXISTS enrollments;
    DROP TABLE IF EXISTS lessons;
    DROP TABLE IF EXISTS modules;
    DROP TABLE IF EXISTS courses;
    DROP TABLE IF EXISTS categories;
    DROP TABLE IF EXISTS users;
    DROP TABLE IF EXISTS __drizzle_migrations;
  `);

  // Create tables using the same Drizzle migrations as the live database
  migrate(db, { migrationsFolder });

  console.log("Tables created.");

  // ─── Users ───
  // 1 admin, 3 instructors, 6 hand-written students (plus a generated cohort
  // further down). Priya has a published course but no sales or students, so
  // her dashboard shows the empty state.

  const [admin] = db
    .insert(schema.users)
    .values({
      name: "Alex Rivera",
      email: "alex.rivera@ralph.dev",
      role: UserRole.Admin,
      avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=alex",
      createdAt: daysAgo(450),
    })
    .returning()
    .all();

  const [instructor1] = db
    .insert(schema.users)
    .values({
      name: "Sarah Chen",
      email: "sarah.chen@ralph.dev",
      role: UserRole.Instructor,
      avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=sarah",
      bio: "Senior TypeScript engineer with 10 years of experience building large-scale web applications. Previously at Stripe and Vercel. Passionate about type safety and developer tooling.",
      createdAt: daysAgo(420),
    })
    .returning()
    .all();

  const [instructor2] = db
    .insert(schema.users)
    .values({
      name: "Marcus Johnson",
      email: "marcus.johnson@ralph.dev",
      role: UserRole.Instructor,
      avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=marcus",
      bio: "Full-stack developer and API architect specializing in Node.js and cloud infrastructure. Has built and scaled APIs serving millions of requests daily. Conference speaker and open-source contributor.",
      createdAt: daysAgo(410),
    })
    .returning()
    .all();

  const [instructor3] = db
    .insert(schema.users)
    .values({
      name: "Priya Natarajan",
      email: "priya.natarajan@ralph.dev",
      role: UserRole.Instructor,
      avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=priya",
      bio: "Product designer and accessibility specialist. Has audited design systems for public-sector services and helped teams ship interfaces that work for everyone.",
      createdAt: daysAgo(70),
    })
    .returning()
    .all();

  const students = db
    .insert(schema.users)
    .values([
      {
        name: "Emma Wilson",
        email: "emma.wilson@student.dev",
        role: UserRole.Student,
        avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=emma",
        createdAt: daysAgo(60),
      },
      {
        name: "James Park",
        email: "james.park@student.dev",
        role: UserRole.Student,
        avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=james",
        createdAt: daysAgo(55),
      },
      {
        name: "Olivia Martinez",
        email: "olivia.martinez@student.dev",
        role: UserRole.Student,
        avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=olivia",
        createdAt: daysAgo(45),
      },
      {
        name: "Liam Thompson",
        email: "liam.thompson@student.dev",
        role: UserRole.Student,
        avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=liam",
        createdAt: daysAgo(30),
      },
      {
        name: "Sophia Davis",
        email: "sophia.davis@student.dev",
        role: UserRole.Student,
        avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=sophia",
        createdAt: daysAgo(20),
      },
    ])
    .returning()
    .all();

  const [bossy] = db
    .insert(schema.users)
    .values({
      name: "Bossy McBossface",
      email: "bossy.mcbossface@student.dev",
      role: UserRole.Student,
      avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=bossy",
      createdAt: daysAgo(40),
    })
    .returning()
    .all();

  console.log(
    `Created ${1 + 3 + students.length + 1} users (1 admin, 3 instructors, ${students.length + 1} students).`
  );

  // ─── Categories ───

  const categoriesData = db
    .insert(schema.categories)
    .values([
      { name: "Programming", slug: "programming" },
      { name: "Design", slug: "design" },
      { name: "Data Science", slug: "data-science" },
      { name: "DevOps", slug: "devops" },
      { name: "Marketing", slug: "marketing" },
    ])
    .returning()
    .all();

  const catBySlug = Object.fromEntries(categoriesData.map((c) => [c.slug, c]));

  console.log(`Created ${categoriesData.length} categories.`);

  // Modules and lessons for a course, in position order. Returns the lesson ids
  // in course order (module position, then lesson position).
  type SeedLesson = {
    title: string;
    duration: number;
    content: string;
    videoUrl?: string;
    githubRepoUrl?: string;
  };

  type SeedModule = { title: string; lessons: SeedLesson[] };

  function insertCourseContent(
    courseId: number,
    courseModules: SeedModule[],
    createdDaysAgo: number
  ): number[] {
    const lessonIds: number[] = [];
    for (let mi = 0; mi < courseModules.length; mi++) {
      const modData = courseModules[mi];
      const [mod] = db
        .insert(schema.modules)
        .values({
          courseId,
          title: modData.title,
          position: mi + 1,
          createdAt: daysAgo(createdDaysAgo - mi),
        })
        .returning()
        .all();

      for (let li = 0; li < modData.lessons.length; li++) {
        const lessonData = modData.lessons[li];
        const [lesson] = db
          .insert(schema.lessons)
          .values({
            moduleId: mod.id,
            title: lessonData.title,
            content: lessonData.content,
            videoUrl: lessonData.videoUrl ?? null,
            githubRepoUrl: lessonData.githubRepoUrl ?? null,
            position: li + 1,
            durationMinutes: lessonData.duration,
            createdAt: daysAgo(createdDaysAgo - mi),
          })
          .returning()
          .all();
        lessonIds.push(lesson.id);
      }
    }
    return lessonIds;
  }

  // ─── Course 1: Introduction to TypeScript (Sarah Chen) ───

  const [course1] = db
    .insert(schema.courses)
    .values({
      title: "Introduction to TypeScript",
      slug: "introduction-to-typescript",
      description:
        "Master TypeScript from the ground up. Learn type annotations, interfaces, generics, and advanced patterns that will make your JavaScript code safer and more maintainable. Includes hands-on projects and real-world examples.",
      salesCopy: `## Why TypeScript?

If you've been writing JavaScript and wondering why your code breaks in production with cryptic "undefined is not a function" errors, TypeScript is the answer you've been looking for.

TypeScript adds a powerful type system on top of JavaScript that catches bugs before they ever reach your users. It's not just about finding errors — it's about writing code with confidence, knowing that your editor understands your code as well as you do.

## What You'll Learn

This course takes you from zero TypeScript knowledge to confidently using advanced patterns in real projects. We start with the basics — type annotations, interfaces, and simple generics — and build up to discriminated unions, mapped types, conditional types, and template literal types.

Every concept is taught through practical examples. You won't just learn what a generic is — you'll learn when and why to use one, and how to constrain them for maximum type safety.

### Course Highlights

- **19 lessons** across 5 modules, from setup to advanced patterns
- **Hands-on quizzes** to test your understanding as you go
- **Real-world React examples** showing TypeScript in production code
- **Error handling patterns** using Result types and discriminated unions

## Who Is This Course For?

This course is perfect for JavaScript developers who want to level up their code quality. Whether you're working on a personal project or a large team codebase, TypeScript will make your development experience faster, safer, and more enjoyable.

No prior TypeScript experience required — just a solid understanding of JavaScript fundamentals.

## What Makes This Course Different

Unlike courses that just show you syntax, this course focuses on *thinking in types*. You'll learn to design your types first and let them guide your implementation, catching entire categories of bugs at compile time instead of runtime.

By the end of this course, you'll understand why TypeScript has become the default choice for serious JavaScript development.`,
      instructorId: instructor1.id,
      categoryId: catBySlug["programming"].id,
      status: CourseStatus.Published,
      coverImageUrl: "/images/course-typescript.svg",
      price: 4999,
      createdAt: daysAgo(400),
      updatedAt: daysAgo(10),
    })
    .returning()
    .all();

  // Course 1 modules and lessons
  const c1Modules: SeedModule[] = [
    {
      title: "Getting Started with TypeScript",
      lessons: [
        {
          title: "What is TypeScript?",
          duration: 8,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          githubRepoUrl:
            "https://github.com/total-typescript/ts-intro-what-is-ts",
          content: `## What is TypeScript?

TypeScript is a typed superset of JavaScript that compiles to plain JavaScript. It adds optional static typing and class-based object-oriented programming to the language.

### Why TypeScript?

- Catch errors at compile time instead of runtime
- Better IDE support with autocompletion
- Easier to refactor large codebases
- Self-documenting code through types`,
        },
        {
          title: "Installing and Configuring TypeScript",
          duration: 12,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Setting Up TypeScript

Let's get TypeScript installed and configured in your development environment.

### Installation

\`\`\`bash
npm install -g typescript
tsc --version
\`\`\`

### tsconfig.json

The \`tsconfig.json\` file configures the TypeScript compiler options for your project.`,
        },
        {
          title: "Your First TypeScript Program",
          duration: 15,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          githubRepoUrl:
            "https://github.com/total-typescript/ts-intro-first-program",
          content: `## Hello, TypeScript!

Let's write our first TypeScript program and see the compilation process in action.

\`\`\`typescript
function greet(name: string): string {
  return \\\`Hello, \\\${name}!\\\`;
}

console.log(greet('World'));
\`\`\``,
        },
      ],
    },
    {
      title: "Type System Fundamentals",
      lessons: [
        {
          title: "Primitive Types",
          duration: 10,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Primitive Types

TypeScript supports the same primitive types as JavaScript, plus a few extras.

- \`string\` — text values
- \`number\` — numeric values (integer and float)
- \`boolean\` — true/false
- \`null\` and \`undefined\`
- \`symbol\` and \`bigint\``,
        },
        {
          title: "Arrays and Tuples",
          duration: 12,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Arrays and Tuples

Learn how to type arrays and fixed-length tuples in TypeScript.

\`\`\`typescript
const numbers: number[] = [1, 2, 3];
const pair: [string, number] = ['age', 25];
\`\`\``,
        },
        {
          title: "Type Aliases and Interfaces",
          duration: 18,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Type Aliases vs Interfaces

Both type aliases and interfaces let you define custom types, but they have subtle differences.

### Type Alias

\`\`\`typescript
type User = {
  name: string;
  age: number;
};
\`\`\`

### Interface

\`\`\`typescript
interface User {
  name: string;
  age: number;
}
\`\`\``,
        },
        {
          title: "Union and Intersection Types",
          duration: 14,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Union and Intersection Types

Combine types in powerful ways using unions (\`|\`) and intersections (\`&\`).

\`\`\`typescript
type StringOrNumber = string | number;
type Named = { name: string };
type Aged = { age: number };
type Person = Named & Aged;
\`\`\``,
        },
      ],
    },
    {
      title: "Functions and Generics",
      lessons: [
        {
          title: "Function Types",
          duration: 11,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Typing Functions

TypeScript lets you type function parameters, return values, and even the function itself.

\`\`\`typescript
function add(a: number, b: number): number {
  return a + b;
}

const multiply: (a: number, b: number) => number = (a, b) => a * b;
\`\`\``,
        },
        {
          title: "Generics Basics",
          duration: 20,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          githubRepoUrl:
            "https://github.com/total-typescript/ts-generics-basics",
          content: `## Introduction to Generics

Generics let you write reusable code that works with multiple types while maintaining type safety.

\`\`\`typescript
function identity<T>(value: T): T {
  return value;
}

const str = identity('hello'); // string
const num = identity(42); // number
\`\`\``,
        },
        {
          title: "Generic Constraints",
          duration: 16,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Constraining Generics

Use \`extends\` to limit what types a generic can accept.

\`\`\`typescript
function getLength<T extends { length: number }>(item: T): number {
  return item.length;
}

getLength('hello'); // OK
getLength([1, 2, 3]); // OK
// getLength(42); // Error!
\`\`\``,
        },
        {
          title: "Utility Types",
          duration: 15,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Built-in Utility Types

TypeScript provides several utility types for common type transformations.

- \`Partial<T>\` — makes all properties optional
- \`Required<T>\` — makes all properties required
- \`Pick<T, K>\` — selects specific properties
- \`Omit<T, K>\` — excludes specific properties
- \`Record<K, V>\` — creates an object type with keys K and values V`,
        },
      ],
    },
    {
      title: "Advanced Patterns",
      lessons: [
        {
          title: "Discriminated Unions",
          duration: 14,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Discriminated Unions

A pattern that combines union types with literal types to create type-safe tagged unions.

\`\`\`typescript
type Shape =
  | { kind: 'circle'; radius: number }
  | { kind: 'rectangle'; width: number; height: number };

function area(shape: Shape): number {
  switch (shape.kind) {
    case 'circle': return Math.PI * shape.radius ** 2;
    case 'rectangle': return shape.width * shape.height;
  }
}
\`\`\``,
        },
        {
          title: "Type Guards and Narrowing",
          duration: 13,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Type Guards

Type guards are expressions that narrow a type within a conditional block.

\`\`\`typescript
function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function process(value: string | number) {
  if (isString(value)) {
    console.log(value.toUpperCase()); // string
  } else {
    console.log(value.toFixed(2)); // number
  }
}
\`\`\``,
        },
        {
          title: "Mapped Types",
          duration: 17,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Mapped Types

Create new types by transforming each property of an existing type.

\`\`\`typescript
type Readonly<T> = {
  readonly [K in keyof T]: T[K];
};

type Optional<T> = {
  [K in keyof T]?: T[K];
};
\`\`\``,
        },
        {
          title: "Conditional Types",
          duration: 19,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Conditional Types

Types that depend on a condition, similar to ternary expressions but at the type level.

\`\`\`typescript
type IsString<T> = T extends string ? true : false;

type A = IsString<'hello'>; // true
type B = IsString<42>; // false
\`\`\``,
        },
        {
          title: "Template Literal Types",
          duration: 10,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Template Literal Types

Construct string types using template literal syntax.

\`\`\`typescript
type Color = 'red' | 'blue' | 'green';
type CSSProperty = \\\`color-\\\${Color}\\\`;
// 'color-red' | 'color-blue' | 'color-green'
\`\`\``,
        },
      ],
    },
    {
      title: "Real-World TypeScript",
      lessons: [
        {
          title: "TypeScript with React",
          duration: 22,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          githubRepoUrl:
            "https://github.com/total-typescript/ts-react-examples",
          content: `## TypeScript + React

Learn how to use TypeScript effectively in React applications.

\`\`\`typescript
interface ButtonProps {
  label: string;
  onClick: () => void;
  variant?: 'primary' | 'secondary';
}

function Button({ label, onClick, variant = 'primary' }: ButtonProps) {
  return <button onClick={onClick} className={variant}>{label}</button>;
}
\`\`\``,
        },
        {
          title: "Error Handling Patterns",
          duration: 14,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Error Handling in TypeScript

Strategies for handling errors in a type-safe way.

\`\`\`typescript
type Result<T, E = Error> =
  | { ok: true; value: T }
  | { ok: false; error: E };

function divide(a: number, b: number): Result<number> {
  if (b === 0) return { ok: false, error: new Error('Division by zero') };
  return { ok: true, value: a / b };
}
\`\`\``,
        },
        {
          title: "Course Wrap-Up and Next Steps",
          duration: 8,
          content: `## Congratulations!

You've completed the Introduction to TypeScript course. Here's what we covered:

- TypeScript fundamentals and type system
- Functions, generics, and utility types
- Advanced patterns like discriminated unions and mapped types
- Real-world usage with React

### Next Steps

Practice by converting an existing JavaScript project to TypeScript. Start with strict mode enabled and work through the errors one by one.`,
        },
      ],
    },
  ];

  const course1LessonIds = insertCourseContent(course1.id, c1Modules, 400);

  console.log(
    `Created course "${course1.title}" with ${c1Modules.length} modules and ${course1LessonIds.length} lessons.`
  );

  // ─── Course 2: Building REST APIs with Node.js (Marcus Johnson) ───

  const [course2] = db
    .insert(schema.courses)
    .values({
      title: "Building REST APIs with Node.js",
      slug: "building-rest-apis-with-nodejs",
      description:
        "Learn to build production-ready REST APIs using Node.js and Express. Covers routing, middleware, authentication, database integration, error handling, testing, and deployment best practices.",
      salesCopy: `## Build APIs That Actually Work in Production

Most API tutorials teach you how to return JSON from an endpoint. This course teaches you how to build APIs that handle real traffic, real users, and real problems — the kind you'll face on the job.

From your first Express route to deploying a production-ready API, you'll learn every layer of the stack: routing, middleware, validation, authentication, database integration, testing, and deployment.

## What You'll Build

Throughout this course, you'll build a complete REST API from scratch. Not a toy project — a properly structured API with authentication, input validation, error handling, pagination, and tests.

### Topics Covered

- **Express fundamentals** — routing, middleware chains, request/response lifecycle
- **Input validation with Zod** — never trust user input, validate everything
- **Database integration** — Drizzle ORM with SQLite, CRUD operations, transactions
- **JWT authentication** — secure your endpoints with industry-standard tokens
- **Security hardening** — rate limiting, CORS, security headers with Helmet
- **Testing** — unit tests with Vitest, integration tests with Supertest
- **Deployment** — environment config, process management, CI/CD basics

## Who Should Take This Course?

This course is designed for developers who know JavaScript and want to build backend services. If you've built frontends but never created your own API, this is the perfect next step.

You should be comfortable with JavaScript basics — functions, async/await, and working with objects. No backend experience required.

## Why Node.js for APIs?

Node.js lets you use the same language on both frontend and backend. Its non-blocking I/O model handles concurrent requests efficiently, and the npm ecosystem gives you battle-tested libraries for every common backend task.

Express is the most widely-used Node.js web framework for a reason — it's minimal, flexible, and has a massive community. The patterns you learn here will transfer to any Node.js framework.

## 20 Lessons, 5 Modules, Zero Fluff

Every lesson is focused and practical. No 45-minute lectures where 40 minutes are filler. Each lesson teaches one concept, shows you how to implement it, and moves on.`,
      instructorId: instructor2.id,
      categoryId: catBySlug["programming"].id,
      status: CourseStatus.Published,
      coverImageUrl: "/images/course-nodejs.svg",
      price: 5999,
      createdAt: daysAgo(380),
      updatedAt: daysAgo(5),
    })
    .returning()
    .all();

  const c2Modules: SeedModule[] = [
    {
      title: "API Fundamentals",
      lessons: [
        {
          title: "What is a REST API?",
          duration: 10,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## REST API Fundamentals

REST (Representational State Transfer) is an architectural style for designing networked applications. RESTful APIs use HTTP methods to perform CRUD operations on resources.

### Key Principles

- Stateless communication
- Resource-based URLs
- Standard HTTP methods (GET, POST, PUT, DELETE)
- JSON as the data format`,
        },
        {
          title: "Setting Up Express",
          duration: 15,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          githubRepoUrl:
            "https://github.com/total-typescript/rest-api-express-setup",
          content: `## Express.js Setup

Express is the most popular Node.js web framework for building APIs.

\`\`\`javascript
import express from 'express';

const app = express();
app.use(express.json());

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.listen(3000, () => console.log('Server running on port 3000'));
\`\`\``,
        },
        {
          title: "HTTP Methods and Status Codes",
          duration: 12,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## HTTP Methods

- **GET** — Retrieve resources (200 OK)
- **POST** — Create resources (201 Created)
- **PUT** — Update resources (200 OK)
- **DELETE** — Remove resources (204 No Content)

### Common Status Codes

- 200 OK, 201 Created, 204 No Content
- 400 Bad Request, 401 Unauthorized, 404 Not Found
- 500 Internal Server Error`,
        },
        {
          title: "Request and Response Objects",
          duration: 14,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Working with Request & Response

Express provides rich request and response objects for handling HTTP communication.

\`\`\`javascript
app.post('/api/users', (req, res) => {
  const { name, email } = req.body;
  // ... create user
  res.status(201).json({ id: 1, name, email });
});
\`\`\``,
        },
      ],
    },
    {
      title: "Routing and Middleware",
      lessons: [
        {
          title: "Express Router",
          duration: 13,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Organizing Routes

Use Express Router to organize your API endpoints into logical groups.

\`\`\`javascript
import { Router } from 'express';

const userRouter = Router();
userRouter.get('/', getUsers);
userRouter.get('/:id', getUserById);
userRouter.post('/', createUser);

app.use('/api/users', userRouter);
\`\`\``,
        },
        {
          title: "Custom Middleware",
          duration: 16,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Middleware in Express

Middleware functions have access to the request, response, and next function in the request-response cycle.

\`\`\`javascript
function logger(req, res, next) {
  console.log(\\\`\\\${req.method} \\\${req.url}\\\`);
  next();
}

function authenticate(req, res, next) {
  const token = req.headers.authorization;
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  next();
}
\`\`\``,
        },
        {
          title: "Error Handling Middleware",
          duration: 11,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Centralized Error Handling

Express supports error-handling middleware with four parameters.

\`\`\`javascript
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(err.status || 500).json({
    error: err.message || 'Internal Server Error'
  });
});
\`\`\``,
        },
        {
          title: "Validation with Zod",
          duration: 18,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Request Validation

Use Zod to validate request bodies, query parameters, and URL parameters.

\`\`\`javascript
import { z } from 'zod';

const CreateUserSchema = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  age: z.number().int().positive().optional()
});

app.post('/api/users', (req, res) => {
  const result = CreateUserSchema.safeParse(req.body);
  if (!result.success) return res.status(400).json(result.error);
  // ... create user with result.data
});
\`\`\``,
        },
      ],
    },
    {
      title: "Database Integration",
      lessons: [
        {
          title: "Connecting to a Database",
          duration: 14,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Database Setup

Learn how to connect your API to a database using an ORM.

\`\`\`javascript
import { drizzle } from 'drizzle-orm/better-sqlite3';
import Database from 'better-sqlite3';

const sqlite = new Database('app.db');
const db = drizzle(sqlite);
\`\`\``,
        },
        {
          title: "CRUD Operations",
          duration: 20,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          githubRepoUrl:
            "https://github.com/total-typescript/rest-api-crud-operations",
          content: `## Building CRUD Endpoints

Implement Create, Read, Update, Delete operations for your API resources.

\`\`\`javascript
// Create
app.post('/api/posts', async (req, res) => {
  const post = await db.insert(posts).values(req.body).returning();
  res.status(201).json(post);
});

// Read
app.get('/api/posts/:id', async (req, res) => {
  const post = await db.select().from(posts).where(eq(posts.id, req.params.id));
  if (!post) return res.status(404).json({ error: 'Not found' });
  res.json(post);
});
\`\`\``,
        },
        {
          title: "Pagination and Filtering",
          duration: 15,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Pagination

Implement cursor-based and offset-based pagination for list endpoints.

\`\`\`javascript
app.get('/api/posts', async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 10;
  const offset = (page - 1) * limit;

  const results = await db.select().from(posts)
    .limit(limit).offset(offset);
  res.json({ data: results, page, limit });
});
\`\`\``,
        },
        {
          title: "Transactions",
          duration: 12,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Database Transactions

Use transactions to ensure data consistency when multiple operations must succeed or fail together.

\`\`\`javascript
await db.transaction(async (tx) => {
  const [order] = await tx.insert(orders).values({ userId, total }).returning();
  for (const item of items) {
    await tx.insert(orderItems).values({ orderId: order.id, ...item });
  }
});
\`\`\``,
        },
      ],
    },
    {
      title: "Authentication and Security",
      lessons: [
        {
          title: "JWT Authentication",
          duration: 22,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## JSON Web Tokens

Implement JWT-based authentication for your API.

\`\`\`javascript
import jwt from 'jsonwebtoken';

app.post('/api/login', async (req, res) => {
  const user = await findUser(req.body.email);
  const token = jwt.sign({ userId: user.id }, process.env.JWT_SECRET, {
    expiresIn: '7d'
  });
  res.json({ token });
});
\`\`\``,
        },
        {
          title: "Rate Limiting",
          duration: 10,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Rate Limiting

Protect your API from abuse by limiting the number of requests per client.

\`\`\`javascript
import rateLimit from 'express-rate-limit';

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100 // limit each IP to 100 requests per window
});

app.use('/api/', limiter);
\`\`\``,
        },
        {
          title: "CORS and Security Headers",
          duration: 11,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## CORS Configuration

Configure Cross-Origin Resource Sharing for your API.

\`\`\`javascript
import cors from 'cors';
import helmet from 'helmet';

app.use(cors({ origin: 'https://yourapp.com' }));
app.use(helmet());
\`\`\``,
        },
      ],
    },
    {
      title: "Testing and Deployment",
      lessons: [
        {
          title: "Unit Testing API Routes",
          duration: 18,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Testing with Vitest and Supertest

Write tests for your API endpoints using Vitest and Supertest.

\`\`\`javascript
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../app';

describe('GET /api/users', () => {
  it('returns a list of users', async () => {
    const res = await request(app).get('/api/users');
    expect(res.status).toBe(200);
    expect(res.body).toBeInstanceOf(Array);
  });
});
\`\`\``,
        },
        {
          title: "Integration Testing",
          duration: 16,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Integration Tests

Test complete request flows including database interactions.

\`\`\`javascript
describe('User CRUD', () => {
  it('creates and retrieves a user', async () => {
    const createRes = await request(app)
      .post('/api/users')
      .send({ name: 'Test', email: 'test@test.com' });
    expect(createRes.status).toBe(201);

    const getRes = await request(app)
      .get(\\\`/api/users/\\\${createRes.body.id}\\\`);
    expect(getRes.body.name).toBe('Test');
  });
});
\`\`\``,
        },
        {
          title: "Environment Variables and Config",
          duration: 9,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Configuration Management

Manage environment-specific settings with environment variables.

\`\`\`javascript
const config = {
  port: process.env.PORT || 3000,
  dbUrl: process.env.DATABASE_URL || 'sqlite:app.db',
  jwtSecret: process.env.JWT_SECRET || 'dev-secret'
};
\`\`\``,
        },
        {
          title: "Deploying Your API",
          duration: 14,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Deployment

Deploy your Node.js API to production. We'll cover various hosting options and best practices.

### Deployment Checklist

- Set NODE_ENV=production
- Use a process manager (PM2)
- Set up logging and monitoring
- Configure HTTPS
- Set up CI/CD pipeline`,
        },
        {
          title: "Course Wrap-Up",
          duration: 7,
          content: `## Congratulations!

You've completed the Building REST APIs course. You now have the skills to build, test, and deploy production-ready APIs with Node.js.

### Key Takeaways

- RESTful design principles
- Express routing and middleware
- Database integration and transactions
- Authentication and security
- Testing and deployment`,
        },
      ],
    },
  ];

  const course2LessonIds = insertCourseContent(course2.id, c2Modules, 380);

  console.log(
    `Created course "${course2.title}" with ${c2Modules.length} modules and ${course2LessonIds.length} lessons.`
  );

  // ─── Course 3: Git Fundamentals (Marcus Johnson, free) ───
  // Free, so it reports $0 revenue but still has enrollments and completions.

  const [course3] = db
    .insert(schema.courses)
    .values({
      title: "Git Fundamentals",
      slug: "git-fundamentals",
      description:
        "A free, practical introduction to Git: commits, branches, merging and working with a remote. Everything you need to collaborate on code with confidence.",
      salesCopy: `## Stop Being Scared of Git

Git is the tool every developer uses and few feel comfortable with. This short, free course fixes that.

### What You'll Learn

- **Commits** — what a commit really is, and how to write a good one
- **Branches** — working on features without breaking \`main\`
- **Remotes** — pushing, pulling and opening your first pull request

No prior Git experience required.`,
      instructorId: instructor2.id,
      categoryId: catBySlug["devops"].id,
      status: CourseStatus.Published,
      price: 0,
      createdAt: daysAgo(370),
      updatedAt: daysAgo(60),
    })
    .returning()
    .all();

  const course3LessonIds = insertCourseContent(
    course3.id,
    [
      {
        title: "Working Locally",
        lessons: [
          {
            title: "What Git Is For",
            duration: 6,
            content: `## What Git Is For\n\nGit records snapshots of your project so you can go back in time, work in parallel and collaborate.`,
          },
          {
            title: "Your First Commit",
            duration: 9,
            content: `## Your First Commit\n\n\`\`\`bash\ngit init\ngit add .\ngit commit -m "Initial commit"\n\`\`\``,
          },
          {
            title: "Reading the History",
            duration: 7,
            content: `## Reading the History\n\nUse \`git log --oneline\` to see what happened, and \`git show\` to see a single commit.`,
          },
        ],
      },
      {
        title: "Branches and Remotes",
        lessons: [
          {
            title: "Branching and Merging",
            duration: 11,
            content: `## Branching and Merging\n\n\`\`\`bash\ngit switch -c my-feature\ngit merge my-feature\n\`\`\``,
          },
          {
            title: "Pushing to a Remote",
            duration: 8,
            content: `## Pushing to a Remote\n\nConnect a remote with \`git remote add origin <url>\`, then \`git push -u origin main\`.`,
          },
          {
            title: "Opening a Pull Request",
            duration: 10,
            content: `## Opening a Pull Request\n\nPush your branch, open a pull request, and ask for a review.`,
          },
        ],
      },
    ],
    370
  );

  // ─── Course 4: Advanced TypeScript Patterns (Sarah Chen, draft) ───
  // A draft with a few beta-tester enrollments and progress, so the dashboard
  // can be checked to leave drafts out completely.

  const [course4] = db
    .insert(schema.courses)
    .values({
      title: "Advanced TypeScript Patterns",
      slug: "advanced-typescript-patterns",
      description:
        "Go beyond the basics with branded types, builder patterns, type-level parsing and library-grade generics.",
      salesCopy: `## Work in Progress

This course is still being recorded. It covers branded types, builder patterns, type-level parsing and the generics that power popular libraries.`,
      instructorId: instructor1.id,
      categoryId: catBySlug["programming"].id,
      status: CourseStatus.Draft,
      price: 7999,
      createdAt: daysAgo(60),
      updatedAt: daysAgo(3),
    })
    .returning()
    .all();

  const course4LessonIds = insertCourseContent(
    course4.id,
    [
      {
        title: "Type-Level Safety",
        lessons: [
          {
            title: "Branded Types",
            duration: 12,
            content: `## Branded Types\n\nMake a \`UserId\` that can't be mixed up with a \`PostId\`, even though both are strings.`,
          },
          {
            title: "Builder Patterns",
            duration: 14,
            content: `## Builder Patterns\n\nUse generics to track which fields a builder has set, so \`build()\` only type-checks when it's complete.`,
          },
        ],
      },
      {
        title: "Library-Grade Generics",
        lessons: [
          {
            title: "Type-Level Parsing",
            duration: 16,
            content: `## Type-Level Parsing\n\nParse route strings like \`/users/:id\` into parameter types with template literal types.`,
          },
          {
            title: "Inference Tricks",
            duration: 13,
            content: `## Inference Tricks\n\nConst type parameters, \`NoInfer\`, and how to make inference work for your users.`,
          },
        ],
      },
    ],
    60
  );

  // ─── Course 5: Designing Accessible Interfaces (Priya Natarajan) ───
  // Published but with no students or sales yet: the dashboard's empty state.

  const [course5] = db
    .insert(schema.courses)
    .values({
      title: "Designing Accessible Interfaces",
      slug: "designing-accessible-interfaces",
      description:
        "Design interfaces that work for everyone. Colour contrast, focus states, semantic structure and testing with assistive technology.",
      salesCopy: `## Accessibility Is Design

Accessible interfaces are better interfaces — for everyone. This course teaches the practical skills to build accessibility in from the first sketch.

### Topics

- Colour, contrast and typography
- Focus, keyboard navigation and semantic structure
- Testing with screen readers`,
      instructorId: instructor3.id,
      categoryId: catBySlug["design"].id,
      status: CourseStatus.Published,
      price: 3999,
      createdAt: daysAgo(45),
      updatedAt: daysAgo(10),
    })
    .returning()
    .all();

  insertCourseContent(
    course5.id,
    [
      {
        title: "Visual Accessibility",
        lessons: [
          {
            title: "Colour and Contrast",
            duration: 10,
            content: `## Colour and Contrast\n\nBody text needs a contrast ratio of at least 4.5:1 against its background.`,
          },
          {
            title: "Readable Typography",
            duration: 8,
            content: `## Readable Typography\n\nSize, line height and line length all affect how easily people can read.`,
          },
        ],
      },
      {
        title: "Interaction",
        lessons: [
          {
            title: "Focus and Keyboard Navigation",
            duration: 12,
            content: `## Focus and Keyboard Navigation\n\nEvery interactive element must be reachable and visibly focused using only a keyboard.`,
          },
          {
            title: "Testing with a Screen Reader",
            duration: 15,
            content: `## Testing with a Screen Reader\n\nTurn on VoiceOver or NVDA and try to complete your main user journey.`,
          },
        ],
      },
    ],
    45
  );

  console.log(
    `Created courses "${course3.title}" (free), "${course4.title}" (draft) and "${course5.title}" (no sales).`
  );

  // ─── Quizzes ───
  // Add quizzes to some lessons in both courses

  // Quiz 1: TypeScript Basics Quiz (attached to "Your First TypeScript Program", lesson 3 of course 1)
  const [quiz1] = db
    .insert(schema.quizzes)
    .values({
      lessonId: course1LessonIds[2], // "Your First TypeScript Program"
      title: "TypeScript Basics Quiz",
      passingScore: 0.7,
    })
    .returning()
    .all();

  const quiz1Questions = [
    {
      text: "What does TypeScript compile to?",
      type: QuestionType.MultipleChoice,
      options: [
        { text: "JavaScript", correct: true },
        { text: "WebAssembly", correct: false },
        { text: "Java bytecode", correct: false },
        { text: "Machine code", correct: false },
      ],
    },
    {
      text: "TypeScript is a superset of JavaScript.",
      type: QuestionType.TrueFalse,
      options: [
        { text: "True", correct: true },
        { text: "False", correct: false },
      ],
    },
    {
      text: "Which file configures the TypeScript compiler?",
      type: QuestionType.MultipleChoice,
      options: [
        { text: "tsconfig.json", correct: true },
        { text: "package.json", correct: false },
        { text: "typescript.config.js", correct: false },
        { text: ".tsrc", correct: false },
      ],
    },
  ];

  const quiz1OptionIds: {
    questionId: number;
    optionId: number;
    correct: boolean;
  }[] = [];

  for (let qi = 0; qi < quiz1Questions.length; qi++) {
    const q = quiz1Questions[qi];
    const [question] = db
      .insert(schema.quizQuestions)
      .values({
        quizId: quiz1.id,
        questionText: q.text,
        questionType: q.type,
        position: qi + 1,
      })
      .returning()
      .all();

    for (const opt of q.options) {
      const [option] = db
        .insert(schema.quizOptions)
        .values({
          questionId: question.id,
          optionText: opt.text,
          isCorrect: opt.correct,
        })
        .returning()
        .all();
      quiz1OptionIds.push({
        questionId: question.id,
        optionId: option.id,
        correct: opt.correct,
      });
    }
  }

  // Quiz 2: Generics Quiz (attached to "Generics Basics", lesson index 5 in course 1)
  const [quiz2] = db
    .insert(schema.quizzes)
    .values({
      lessonId: course1LessonIds[7], // "Generics Basics" (module 3, lesson 2)
      title: "Generics Knowledge Check",
      passingScore: 0.6,
    })
    .returning()
    .all();

  const quiz2Questions = [
    {
      text: "What is the primary benefit of generics?",
      type: QuestionType.MultipleChoice,
      options: [
        { text: "Code reusability with type safety", correct: true },
        { text: "Faster execution speed", correct: false },
        { text: "Smaller bundle size", correct: false },
        { text: "Better error messages", correct: false },
      ],
    },
    {
      text: "Generic type parameters can be constrained using the 'extends' keyword.",
      type: QuestionType.TrueFalse,
      options: [
        { text: "True", correct: true },
        { text: "False", correct: false },
      ],
    },
  ];

  const quiz2OptionIds: {
    questionId: number;
    optionId: number;
    correct: boolean;
  }[] = [];

  for (let qi = 0; qi < quiz2Questions.length; qi++) {
    const q = quiz2Questions[qi];
    const [question] = db
      .insert(schema.quizQuestions)
      .values({
        quizId: quiz2.id,
        questionText: q.text,
        questionType: q.type,
        position: qi + 1,
      })
      .returning()
      .all();

    for (const opt of q.options) {
      const [option] = db
        .insert(schema.quizOptions)
        .values({
          questionId: question.id,
          optionText: opt.text,
          isCorrect: opt.correct,
        })
        .returning()
        .all();
      quiz2OptionIds.push({
        questionId: question.id,
        optionId: option.id,
        correct: opt.correct,
      });
    }
  }

  // Quiz 3: REST API Basics (attached to "HTTP Methods and Status Codes", lesson index 2 in course 2)
  const [quiz3] = db
    .insert(schema.quizzes)
    .values({
      lessonId: course2LessonIds[2], // "HTTP Methods and Status Codes"
      title: "HTTP Methods Quiz",
      passingScore: 0.7,
    })
    .returning()
    .all();

  const quiz3Questions = [
    {
      text: "Which HTTP method is used to create a new resource?",
      type: QuestionType.MultipleChoice,
      options: [
        { text: "POST", correct: true },
        { text: "GET", correct: false },
        { text: "PUT", correct: false },
        { text: "PATCH", correct: false },
      ],
    },
    {
      text: "A 404 status code means the server encountered an internal error.",
      type: QuestionType.TrueFalse,
      options: [
        { text: "True", correct: false },
        { text: "False", correct: true },
      ],
    },
    {
      text: "Which status code indicates successful resource creation?",
      type: QuestionType.MultipleChoice,
      options: [
        { text: "201 Created", correct: true },
        { text: "200 OK", correct: false },
        { text: "204 No Content", correct: false },
        { text: "202 Accepted", correct: false },
      ],
    },
  ];

  const quiz3OptionIds: {
    questionId: number;
    optionId: number;
    correct: boolean;
  }[] = [];

  for (let qi = 0; qi < quiz3Questions.length; qi++) {
    const q = quiz3Questions[qi];
    const [question] = db
      .insert(schema.quizQuestions)
      .values({
        quizId: quiz3.id,
        questionText: q.text,
        questionType: q.type,
        position: qi + 1,
      })
      .returning()
      .all();

    for (const opt of q.options) {
      const [option] = db
        .insert(schema.quizOptions)
        .values({
          questionId: question.id,
          optionText: opt.text,
          isCorrect: opt.correct,
        })
        .returning()
        .all();
      quiz3OptionIds.push({
        questionId: question.id,
        optionId: option.id,
        correct: opt.correct,
      });
    }
  }

  console.log("Created 3 quizzes with questions and options.");

  // ─── Enrollments ───
  // Varied enrollment patterns:
  // - Emma: enrolled in both courses (nearly complete in course 1, mid-way in course 2)
  // - James: enrolled in course 1 only (completed)
  // - Olivia: enrolled in both courses (just started course 1, mid-way in course 2)
  // - Liam: enrolled in course 2 only (just started, abandoned)
  // - Sophia: enrolled in course 1 only (recently enrolled, barely started)

  // No enrollment is given a completedAt here. Once every lesson progress row
  // exists, completion is derived from it (see "Enrollment Completion" below).
  const jamesFirstLessonDaysAgo = 45;

  db.insert(schema.enrollments)
    .values([
      { userId: students[0].id, courseId: course1.id, enrolledAt: daysAgo(50) },
      { userId: students[0].id, courseId: course2.id, enrolledAt: daysAgo(40) },
      { userId: students[1].id, courseId: course1.id, enrolledAt: daysAgo(45) },
      { userId: students[2].id, courseId: course1.id, enrolledAt: daysAgo(35) },
      { userId: students[2].id, courseId: course2.id, enrolledAt: daysAgo(30) },
      { userId: students[3].id, courseId: course2.id, enrolledAt: daysAgo(25) },
      { userId: students[4].id, courseId: course1.id, enrolledAt: daysAgo(15) },
    ])
    .run();

  console.log("Created 7 enrollments.");

  // ─── Course Ratings ───
  // Star ratings from enrolled students only. Not everyone rates.
  // Course 1 averages 4.3 (4 ratings), course 2 averages 4.5 (2 ratings).

  db.insert(schema.courseRatings)
    .values([
      {
        userId: students[0].id,
        courseId: course1.id,
        rating: 5,
        createdAt: daysAgo(20),
        updatedAt: daysAgo(20),
      },
      {
        userId: students[1].id,
        courseId: course1.id,
        rating: 5,
        createdAt: daysAgo(9),
        updatedAt: daysAgo(9),
      },
      {
        userId: students[2].id,
        courseId: course1.id,
        rating: 4,
        createdAt: daysAgo(18),
        updatedAt: daysAgo(18),
      },
      {
        userId: students[4].id,
        courseId: course1.id,
        rating: 3,
        createdAt: daysAgo(5),
        updatedAt: daysAgo(5),
      },
      {
        userId: students[0].id,
        courseId: course2.id,
        rating: 4,
        createdAt: daysAgo(12),
        updatedAt: daysAgo(12),
      },
      {
        userId: students[3].id,
        courseId: course2.id,
        rating: 5,
        createdAt: daysAgo(8),
        updatedAt: daysAgo(8),
      },
    ])
    .run();

  console.log("Created 6 course ratings.");

  // ─── Lesson Comments ───
  // Covers every state the Q&A feature can be in, so the instructor queue and
  // the lesson thread both have something real to render: answered threads,
  // questions still waiting (two of them stale enough to flag), a question only
  // another student replied to (still unanswered), an edited comment, and a
  // deleted question kept as a tombstone because it has a reply.
  // Only enrolled students comment.

  function comment(values: typeof schema.comments.$inferInsert) {
    const [row] = db.insert(schema.comments).values(values).returning().all();
    return row;
  }

  // Answered: student asks, Sarah answers, student confirms.
  const c1q1 = comment({
    lessonId: course1LessonIds[2],
    userId: students[0].id,
    body: "I'm getting `tsc: command not found` when I run the compile step. Did I miss an install somewhere?",
    createdAt: daysAgo(30),
  });
  comment({
    lessonId: course1LessonIds[2],
    userId: instructor1.id,
    parentId: c1q1.id,
    body: "That usually means TypeScript is installed locally but not on your PATH. Two options:\n\n```bash\nnpx tsc --version\n```\n\nor install it globally with `npm i -g typescript`. I'd stick with `npx` — it keeps the version pinned to the project.",
    createdAt: daysAgo(29),
  });
  comment({
    lessonId: course1LessonIds[2],
    userId: students[0].id,
    parentId: c1q1.id,
    body: "`npx` did it. Thank you!",
    createdAt: daysAgo(29),
  });

  // Waiting, and stale enough to flag amber in the queue.
  comment({
    lessonId: course1LessonIds[7],
    userId: students[2].id,
    body: "Why does this fail to infer? I expected `T` to come out as `string`.\n\n```typescript\nfunction first<T>(items: T[]): T {\n  return items[0];\n}\n\nconst x = first([]);\n```",
    createdAt: daysAgo(6),
  });

  // Waiting, but posted today — should look calm in the queue.
  comment({
    lessonId: course1LessonIds[4],
    userId: students[4].id,
    body: "Is there a reason to prefer `interface` over `type` here, or is it purely style?",
    createdAt: daysAgo(1),
  });

  // Another student replied, but no staff has — still counts as unanswered.
  const c1q4 = comment({
    lessonId: course1LessonIds[3],
    userId: students[1].id,
    body: "Does strict mode change anything about how this example behaves?",
    createdAt: daysAgo(4),
  });
  comment({
    lessonId: course1LessonIds[3],
    userId: students[0].id,
    parentId: c1q4.id,
    body: "I think it only affects the null checks, but I'd like a second opinion too.",
    createdAt: daysAgo(4),
  });

  // Edited by its author — renders an "(edited)" marker.
  const c1q5 = comment({
    lessonId: course1LessonIds[0],
    userId: students[1].id,
    body: "Coming from JavaScript, how much of this will feel familiar? (Edited to add: I've used JSDoc types before.)",
    createdAt: daysAgo(40),
    editedAt: daysAgo(39),
  });
  comment({
    lessonId: course1LessonIds[0],
    userId: instructor1.id,
    parentId: c1q5.id,
    body: "Most of it. If you've written JSDoc types you already understand the mental model — the syntax is just less noisy.",
    createdAt: daysAgo(39),
  });

  // Deleted question that keeps its reply — renders as a tombstone.
  const c1q6 = comment({
    lessonId: course1LessonIds[1],
    userId: students[4].id,
    body: "Posted this on the wrong lesson, sorry!",
    createdAt: daysAgo(12),
    deletedAt: daysAgo(12),
  });
  comment({
    lessonId: course1LessonIds[1],
    userId: instructor1.id,
    parentId: c1q6.id,
    body: "No problem at all — asked and answered over on the generics lesson.",
    createdAt: daysAgo(12),
  });

  // Course 2: waiting a long time.
  comment({
    lessonId: course2LessonIds[2],
    userId: students[3].id,
    body: "When would you return a 422 instead of a 400? The distinction still isn't clicking for me.",
    createdAt: daysAgo(9),
  });

  // Course 2: answered by an admin rather than the owning instructor.
  const c2q2 = comment({
    lessonId: course2LessonIds[0],
    userId: students[2].id,
    body: "Are the example requests in this lesson hitting a real API, or is it all mocked?",
    createdAt: daysAgo(14),
  });
  comment({
    lessonId: course2LessonIds[0],
    userId: admin.id,
    parentId: c2q2.id,
    body: "All mocked — nothing leaves your machine. The repo linked on the lesson has the fixtures.",
    createdAt: daysAgo(13),
  });

  // An instructor's own top-level post never queues up as work for themselves.
  comment({
    lessonId: course2LessonIds[1],
    userId: instructor2.id,
    body: "Heads up: the status code table was updated this week to include 418. Refresh if you cached the old one.",
    createdAt: daysAgo(7),
  });

  console.log("Created 15 lesson comments across 9 threads.");

  // ─── Lesson Progress ───

  // Helper to mark lessons as complete
  function markComplete(
    userId: number,
    lessonId: number,
    daysAgoCompleted: number
  ) {
    db.insert(schema.lessonProgress)
      .values({
        userId,
        lessonId,
        status: LessonProgressStatus.Completed,
        completedAt: daysAgo(daysAgoCompleted),
      })
      .run();
  }

  function markInProgress(userId: number, lessonId: number) {
    db.insert(schema.lessonProgress)
      .values({
        userId,
        lessonId,
        status: LessonProgressStatus.InProgress,
      })
      .run();
  }

  // Emma (students[0]) — nearly complete in course 1 (17 of 19 lessons done)
  for (let i = 0; i < 17; i++) {
    markComplete(students[0].id, course1LessonIds[i], 50 - i);
  }
  markInProgress(students[0].id, course1LessonIds[17]);

  // Emma — mid-way through course 2 (10 of 20 lessons done)
  for (let i = 0; i < 10; i++) {
    markComplete(students[0].id, course2LessonIds[i], 40 - i);
  }
  markInProgress(students[0].id, course2LessonIds[10]);

  // James (students[1]) — completed all of course 1
  for (let i = 0; i < course1LessonIds.length; i++) {
    markComplete(
      students[1].id,
      course1LessonIds[i],
      jamesFirstLessonDaysAgo - i
    );
  }

  // Olivia (students[2]) — just started course 1 (3 lessons done)
  for (let i = 0; i < 3; i++) {
    markComplete(students[2].id, course1LessonIds[i], 30 - i);
  }
  markInProgress(students[2].id, course1LessonIds[3]);

  // Olivia — mid-way through course 2 (8 lessons done)
  for (let i = 0; i < 8; i++) {
    markComplete(students[2].id, course2LessonIds[i], 28 - i);
  }

  // Liam (students[3]) — just started course 2, abandoned (2 lessons done)
  for (let i = 0; i < 2; i++) {
    markComplete(students[3].id, course2LessonIds[i], 22 - i);
  }

  // Sophia (students[4]) — barely started course 1 (1 lesson done)
  markComplete(students[4].id, course1LessonIds[0], 12);
  markInProgress(students[4].id, course1LessonIds[1]);

  console.log("Created lesson progress records.");

  // ─── Quiz Attempts ───

  type SeedQuiz = {
    id: number;
    passingScore: number;
    options: { questionId: number; optionId: number; correct: boolean }[];
  };

  const seedQuiz1: SeedQuiz = { ...quiz1, options: quiz1OptionIds };
  const seedQuiz2: SeedQuiz = { ...quiz2, options: quiz2OptionIds };
  const seedQuiz3: SeedQuiz = { ...quiz3, options: quiz3OptionIds };

  // Records an attempt with answers. Passing follows the quiz's own passing score.
  function recordQuizAttempt(
    userId: number,
    quiz: SeedQuiz,
    selectedCorrectIndices: number[], // which questions (0-based) the student got right
    attemptedAt: string
  ) {
    const questionIds = [...new Set(quiz.options.map((o) => o.questionId))];
    const score = selectedCorrectIndices.length / questionIds.length;
    const passed = score >= quiz.passingScore;

    const [attempt] = db
      .insert(schema.quizAttempts)
      .values({ userId, quizId: quiz.id, score, passed, attemptedAt })
      .returning()
      .all();

    for (let qi = 0; qi < questionIds.length; qi++) {
      const qId = questionIds[qi];
      const qOptions = quiz.options.filter((o) => o.questionId === qId);
      const correct = selectedCorrectIndices.includes(qi);
      const selectedOption = qOptions.find((o) => o.correct === correct)!;

      db.insert(schema.quizAnswers)
        .values({
          attemptId: attempt.id,
          questionId: qId,
          selectedOptionId: selectedOption.optionId,
        })
        .run();
    }
  }

  // Emma — passed quiz 1 (3/3 correct)
  recordQuizAttempt(students[0].id, seedQuiz1, [0, 1, 2], daysAgo(35));

  // Emma — passed quiz 2 (2/2 correct)
  recordQuizAttempt(students[0].id, seedQuiz2, [0, 1], daysAgo(30));

  // Emma — passed quiz 3 (2/3 correct, just barely at 67% with 70% passing = fail, then retake)
  recordQuizAttempt(students[0].id, seedQuiz3, [0, 2], daysAgo(28));
  // Retake — all correct
  recordQuizAttempt(students[0].id, seedQuiz3, [0, 1, 2], daysAgo(27));

  // James — passed quiz 1 (3/3 correct)
  recordQuizAttempt(students[1].id, seedQuiz1, [0, 1, 2], daysAgo(40));

  // James — passed quiz 2 (2/2 correct)
  recordQuizAttempt(students[1].id, seedQuiz2, [0, 1], daysAgo(35));

  // Olivia — failed quiz 1 first attempt (1/3 correct), then passed on retry (3/3)
  recordQuizAttempt(students[2].id, seedQuiz1, [0], daysAgo(25));
  recordQuizAttempt(students[2].id, seedQuiz1, [0, 1, 2], daysAgo(24));

  // Olivia — passed quiz 3 (3/3 correct)
  recordQuizAttempt(students[2].id, seedQuiz3, [0, 1, 2], daysAgo(20));

  // Sophia — failed quiz 1 (1/3 correct, hasn't retaken yet)
  recordQuizAttempt(students[4].id, seedQuiz1, [1], daysAgo(10));

  console.log("Created quiz attempts and answers.");

  // ─── Video Watch Events ───
  // Sprinkle some realistic watch events

  function addWatchEvent(
    userId: number,
    lessonId: number,
    eventType: string,
    positionSeconds: number,
    eventDaysAgo: number
  ) {
    db.insert(schema.videoWatchEvents)
      .values({
        userId,
        lessonId,
        eventType,
        positionSeconds,
        createdAt: daysAgo(eventDaysAgo),
      })
      .run();
  }

  // Emma watching course 1 lesson 1 (8 min video)
  addWatchEvent(students[0].id, course1LessonIds[0], "play", 0, 50);
  addWatchEvent(students[0].id, course1LessonIds[0], "pause", 180, 50);
  addWatchEvent(students[0].id, course1LessonIds[0], "play", 180, 49);
  addWatchEvent(students[0].id, course1LessonIds[0], "ended", 480, 49);

  // James watching course 1 lesson 1
  addWatchEvent(students[1].id, course1LessonIds[0], "play", 0, 45);
  addWatchEvent(students[1].id, course1LessonIds[0], "ended", 480, 45);

  // Liam started watching course 2 lesson 1 but stopped mid-way
  addWatchEvent(students[3].id, course2LessonIds[0], "play", 0, 22);
  addWatchEvent(students[3].id, course2LessonIds[0], "pause", 300, 22);
  addWatchEvent(students[3].id, course2LessonIds[0], "seek", 150, 21);
  addWatchEvent(students[3].id, course2LessonIds[0], "play", 150, 21);
  addWatchEvent(students[3].id, course2LessonIds[0], "pause", 360, 21);

  console.log("Created video watch events.");

  // ─── Purchases ───
  // Individual purchases for enrolled students

  const [purchase1] = db
    .insert(schema.purchases)
    .values({
      userId: students[0].id, // Emma — bought course 1 individually
      courseId: course1.id,
      amountPaid: 4999,
      country: "US",
      createdAt: daysAgo(50),
    })
    .returning()
    .all();

  db.insert(schema.purchases)
    .values({
      userId: students[0].id, // Emma — bought course 2 individually
      courseId: course2.id,
      amountPaid: 5999,
      country: "US",
      createdAt: daysAgo(40),
    })
    .run();

  db.insert(schema.purchases)
    .values({
      userId: students[1].id, // James — bought course 1 with PPP discount (India)
      courseId: course1.id,
      amountPaid: 2500,
      country: "IN",
      createdAt: daysAgo(45),
    })
    .run();

  db.insert(schema.purchases)
    .values({
      userId: students[2].id, // Olivia — bought course 1 individually
      courseId: course1.id,
      amountPaid: 4999,
      country: "US",
      createdAt: daysAgo(35),
    })
    .run();

  db.insert(schema.purchases)
    .values({
      userId: students[4].id, // Sophia — bought course 1 individually
      courseId: course1.id,
      amountPaid: 4999,
      country: "US",
      createdAt: daysAgo(15),
    })
    .run();

  console.log("Created 5 individual purchases.");

  // ─── Teams, Team Members, and Coupons ───
  // Bossy McBossface bought 5 team seats for course 2; Olivia and Liam redeemed coupons

  const [team1] = db
    .insert(schema.teams)
    .values({ createdAt: daysAgo(30) })
    .returning()
    .all();

  db.insert(schema.teamMembers)
    .values({
      teamId: team1.id,
      userId: bossy.id,
      role: TeamMemberRole.Admin,
      createdAt: daysAgo(30),
    })
    .run();

  // Team purchase by Bossy McBossface for course 2 (5 seats)
  const [teamPurchase] = db
    .insert(schema.purchases)
    .values({
      userId: bossy.id,
      courseId: course2.id,
      amountPaid: 5999 * 5,
      country: "US",
      createdAt: daysAgo(30),
    })
    .returning()
    .all();

  // Generate 5 coupons for the team purchase
  const couponCodes = [
    "TEAM-NODEJS-A1B2C3",
    "TEAM-NODEJS-D4E5F6",
    "TEAM-NODEJS-G7H8I9",
    "TEAM-NODEJS-J0K1L2",
    "TEAM-NODEJS-M3N4O5",
  ];

  const seededCoupons = db
    .insert(schema.coupons)
    .values(
      couponCodes.map((code) => ({
        teamId: team1.id,
        courseId: course2.id,
        code,
        purchaseId: teamPurchase.id,
        createdAt: daysAgo(30),
      }))
    )
    .returning()
    .all();

  // Redeem 2 coupons: Olivia (students[2]) and Liam (students[3])
  // Olivia already has an enrollment for course 2 from the enrollments section above
  db.update(schema.coupons)
    .set({
      redeemedByUserId: students[2].id,
      redeemedAt: daysAgo(30),
    })
    .where(eq(schema.coupons.id, seededCoupons[0].id))
    .run();

  // Liam already has an enrollment for course 2 from the enrollments section above
  db.update(schema.coupons)
    .set({
      redeemedByUserId: students[3].id,
      redeemedAt: daysAgo(25),
    })
    .where(eq(schema.coupons.id, seededCoupons[1].id))
    .run();

  console.log(
    `Created 1 team with Bossy McBossface as admin, 1 team purchase, and ${seededCoupons.length} coupons (2 redeemed, 3 available).`
  );

  // ─── Generated Cohort ───
  // 34 more students so the instructor dashboard has realistic volume: sign-ups
  // spread over the last 12 months (denser recently, like a growing course),
  // purchases at regional prices from every pricing tier, lesson progress that
  // drops off through each course, mixed quiz results with retakes, and watch
  // events up to the day before the seed runs. Everything is drawn from a
  // fixed-seed PRNG, so the cohort is identical on every run.

  const rng = createRng(14);

  const cohortNames = [
    "Noah Fischer",
    "Ava Kowalski",
    "Mateo Silva",
    "Isabella Rossi",
    "Lucas Moreau",
    "Mia Andersson",
    "Ethan Brooks",
    "Zara Ahmed",
    "Leo Tanaka",
    "Chloe Dubois",
    "Arjun Mehta",
    "Grace O'Connor",
    "Diego Hernández",
    "Hana Suzuki",
    "Samuel Adeyemi",
    "Ella Novak",
    "Rafael Costa",
    "Maya Kapoor",
    "Oscar Lindqvist",
    "Amara Okonkwo",
    "Felix Wagner",
    "Lucia Romero",
    "Kenji Watanabe",
    "Nina Petrova",
    "Tomás Reyes",
    "Aisha Bello",
    "Daniel Kim",
    "Freya Jensen",
    "Ravi Iyer",
    "Sofia Esposito",
    "Kwame Mensah",
    "Lily Nguyen",
    "Bilal Qureshi",
    // Buys the second team purchase; doesn't take the course themselves.
    "Hannah Becker",
  ];

  // Weighted towards full-price markets, but covering every regional tier.
  const cohortCountries = [
    "US",
    "US",
    "US",
    "GB",
    "GB",
    "DE",
    "CA",
    "AU", // Tier 1
    "BR",
    "BR",
    "PL",
    "MX", // Tier 2
    "IN",
    "IN",
    "IN",
    "PH",
    "ZA", // Tier 3
    "NG",
    "KE",
    "PK", // Tier 4
  ];

  type SeedCourse = {
    id: number;
    price: number;
    status: CourseStatus;
    lessonIds: number[];
  };
  const seedCourse1: SeedCourse = { ...course1, lessonIds: course1LessonIds };
  const seedCourse2: SeedCourse = { ...course2, lessonIds: course2LessonIds };
  const seedCourse3: SeedCourse = { ...course3, lessonIds: course3LessonIds };
  const seedCourse4: SeedCourse = { ...course4, lessonIds: course4LessonIds };

  type CohortEnrollment = {
    course: SeedCourse;
    enrolledDay: number;
    viaTeamCoupon?: boolean;
  };
  type CohortLearner = {
    name: string;
    country: string;
    signupDay: number;
    enrollments: CohortEnrollment[];
  };

  const learnerNames = cohortNames.slice(0, -1);
  const teamBuyerName = cohortNames[cohortNames.length - 1];

  const learners: CohortLearner[] = learnerNames.map((name, i) => {
    const progress = i / (learnerNames.length - 1);
    const signupDay = Math.max(
      1,
      Math.min(
        364,
        Math.round(364 * Math.pow(1 - progress, 1.5)) + rng.int(0, 2)
      )
    );
    // Everyone buys one paid course; some add the free course or the other one.
    const primary = i % 2 === 0 ? seedCourse1 : seedCourse2;
    const enrollments: CohortEnrollment[] = [
      { course: primary, enrolledDay: signupDay },
    ];
    for (const extra of [
      seedCourse3,
      primary === seedCourse1 ? seedCourse2 : seedCourse1,
    ]) {
      if (rng.next() < 0.35) {
        const enrolledDay = signupDay - rng.int(2, 45);
        if (enrolledDay >= 1) enrollments.push({ course: extra, enrolledDay });
      }
    }
    return { name, country: rng.pick(cohortCountries), signupDay, enrollments };
  });

  // Second team purchase: Hannah buys 8 seats of course 1 in Germany, and three
  // course 1 learners join through her coupons instead of buying.
  const team2 = { country: "DE", seats: 8, purchasedDay: 210 };
  const teamRedeemers = learners
    .filter(
      (l) =>
        l.enrollments[0].course === seedCourse1 &&
        l.signupDay < team2.purchasedDay - 5 &&
        l.signupDay > 30
    )
    .slice(0, 3);
  for (const learner of teamRedeemers) {
    learner.country = team2.country;
    learner.enrollments[0].viaTeamCoupon = true;
  }

  // Beta testers for the draft course: three long-standing learners.
  const betaDays = [50, 42, 35];
  learners
    .filter((l) => l.signupDay > 90)
    .slice(0, betaDays.length)
    .forEach((learner, i) =>
      learner.enrollments.push({
        course: seedCourse4,
        enrolledDay: betaDays[i],
      })
    );

  function cohortStudent(name: string, createdDaysAgo: number) {
    const slug = slugify(name);
    return {
      name,
      email: `${slug.replace(/-/g, ".")}@student.dev`,
      role: UserRole.Student,
      avatarUrl: `https://api.dicebear.com/9.x/avataaars/svg?seed=${slug}`,
      createdAt: daysAgo(createdDaysAgo),
    };
  }

  const cohortUsers = db
    .insert(schema.users)
    .values([
      ...learners.map((l) =>
        cohortStudent(l.name, l.signupDay + rng.int(0, 5))
      ),
      cohortStudent(teamBuyerName, team2.purchasedDay + 3),
    ])
    .returning()
    .all();
  const teamBuyer = cohortUsers[cohortUsers.length - 1];

  // Team 2: the purchase and its coupons exist before anyone redeems them.
  const [team2Row] = db
    .insert(schema.teams)
    .values({ createdAt: daysAgo(team2.purchasedDay) })
    .returning()
    .all();
  db.insert(schema.teamMembers)
    .values({
      teamId: team2Row.id,
      userId: teamBuyer.id,
      role: TeamMemberRole.Admin,
      createdAt: daysAgo(team2.purchasedDay),
    })
    .run();
  const [team2Purchase] = db
    .insert(schema.purchases)
    .values({
      userId: teamBuyer.id,
      courseId: course1.id,
      amountPaid: calculatePppPrice(course1.price, team2.country) * team2.seats,
      country: team2.country,
      createdAt: daysAgo(team2.purchasedDay),
    })
    .returning()
    .all();
  const team2Coupons = db
    .insert(schema.coupons)
    .values(
      Array.from({ length: team2.seats }, (_, k) => ({
        teamId: team2Row.id,
        courseId: course1.id,
        code: `TEAM-TYPESCRIPT-${String(k + 1).padStart(2, "0")}X7Q`,
        purchaseId: team2Purchase.id,
        createdAt: daysAgo(team2.purchasedDay),
      }))
    )
    .returning()
    .all();
  let nextTeam2Coupon = 0;

  const lessonDurations = new Map(
    db
      .select({
        id: schema.lessons.id,
        duration: schema.lessons.durationMinutes,
      })
      .from(schema.lessons)
      .all()
      .map((l) => [l.id, l.duration ?? 10])
  );
  const quizByLesson = new Map<number, SeedQuiz>([
    [quiz1.lessonId, seedQuiz1],
    [quiz2.lessonId, seedQuiz2],
    [quiz3.lessonId, seedQuiz3],
  ]);

  function cohortQuizAttempt(
    userId: number,
    quiz: SeedQuiz,
    pass: boolean,
    at: number
  ) {
    const questionCount = new Set(quiz.options.map((o) => o.questionId)).size;
    const needed = Math.ceil(quiz.passingScore * questionCount - 1e-9);
    const correctCount = pass
      ? rng.int(needed, questionCount)
      : rng.int(0, needed - 1);
    const indices = Array.from({ length: questionCount }, (_, qi) => qi);
    const correct = rng
      .shuffle(indices)
      .slice(0, correctCount)
      .sort((a, b) => a - b);
    recordQuizAttempt(userId, quiz, correct, minutesAgo(at));
  }

  function watch(
    userId: number,
    lessonId: number,
    eventType: string,
    positionSeconds: number,
    at: number
  ) {
    db.insert(schema.videoWatchEvents)
      .values({
        userId,
        lessonId,
        eventType,
        positionSeconds,
        createdAt: minutesAgo(at),
      })
      .run();
  }

  // Works through a course in order from `startAt` (minutes before the anchor).
  // About 30% finish; the rest stop part-way, skewed towards the early lessons,
  // which gives the funnel its drop-off. Pace varies from bingeing to a lesson
  // every week or two, so slow learners are still active near the seed date.
  function simulateProgress(
    userId: number,
    course: SeedCourse,
    startAt: number
  ) {
    const total = course.lessonIds.length;
    const target =
      rng.next() < 0.3 ? total : Math.floor(total * Math.pow(rng.next(), 1.7));
    const maxGap = rng.pick([1, 3, 7, 14]) * MINUTES_PER_DAY;
    let at = startAt;
    let completed = 0;

    while (completed < target) {
      const next = at - rng.int(90, maxGap);
      if (next <= 0) break;
      at = next;
      const lessonId = course.lessonIds[completed];
      const minutes = lessonDurations.get(lessonId)!;
      watch(userId, lessonId, "play", 0, at + minutes);
      watch(userId, lessonId, "ended", minutes * 60, at);
      db.insert(schema.lessonProgress)
        .values({
          userId,
          lessonId,
          status: LessonProgressStatus.Completed,
          completedAt: minutesAgo(at),
        })
        .run();
      completed++;

      const quiz = quizByLesson.get(lessonId);
      if (quiz) {
        let attemptAt = at - rng.int(5, 60);
        if (attemptAt > 0) {
          const passedFirst = rng.next() < 0.6;
          cohortQuizAttempt(userId, quiz, passedFirst, attemptAt);
          if (!passedFirst && rng.next() < 0.65) {
            attemptAt -= rng.int(30, 2 * MINUTES_PER_DAY);
            if (attemptAt > 0) {
              cohortQuizAttempt(userId, quiz, rng.next() < 0.8, attemptAt);
            }
          }
        }
      }
    }

    // Many who stopped have the next lesson open, part-watched.
    if (completed < total && rng.next() < 0.6) {
      const lessonId = course.lessonIds[completed];
      db.insert(schema.lessonProgress)
        .values({ userId, lessonId, status: LessonProgressStatus.InProgress })
        .run();
      const watchedAt = at - rng.int(30, MINUTES_PER_DAY);
      if (watchedAt > 0) {
        const stoppedAt = rng.int(30, lessonDurations.get(lessonId)! * 60 - 30);
        watch(
          userId,
          lessonId,
          "play",
          0,
          watchedAt + Math.ceil(stoppedAt / 60)
        );
        watch(userId, lessonId, "pause", stoppedAt, watchedAt);
      }
    }
  }

  let cohortEnrollmentCount = 0;
  let cohortPurchaseCount = 0;

  learners.forEach((learner, i) => {
    const user = cohortUsers[i];
    for (const enrollment of learner.enrollments) {
      const enrolledAt =
        enrollment.enrolledDay * MINUTES_PER_DAY - rng.int(0, 1200);
      db.insert(schema.enrollments)
        .values({
          userId: user.id,
          courseId: enrollment.course.id,
          enrolledAt: minutesAgo(enrolledAt),
        })
        .run();
      cohortEnrollmentCount++;

      if (enrollment.viaTeamCoupon) {
        db.update(schema.coupons)
          .set({
            redeemedByUserId: user.id,
            redeemedAt: minutesAgo(enrolledAt),
          })
          .where(eq(schema.coupons.id, team2Coupons[nextTeam2Coupon++].id))
          .run();
      } else if (
        enrollment.course.price > 0 &&
        enrollment.course.status !== CourseStatus.Draft
      ) {
        db.insert(schema.purchases)
          .values({
            userId: user.id,
            courseId: enrollment.course.id,
            amountPaid: calculatePppPrice(
              enrollment.course.price,
              learner.country
            ),
            country: learner.country,
            createdAt: minutesAgo(enrolledAt),
          })
          .run();
        cohortPurchaseCount++;
      }

      simulateProgress(user.id, enrollment.course, enrolledAt);
    }
  });

  console.log(
    `Created a cohort of ${cohortUsers.length} students with ${cohortEnrollmentCount} enrollments and ${cohortPurchaseCount} purchases, plus a team of ${team2.seats} seats (${nextTeam2Coupon} redeemed).`
  );

  // ─── Enrollment Completion ───
  // Applies the rule from #2 to everything above: an enrollment whose lessons
  // are all complete is completed at its latest lesson completion; no other
  // enrollment has a completedAt.

  const completedEnrollments = backfillEnrollmentCompletions();
  console.log(`Marked ${completedEnrollments} enrollments as completed.`);

  // ─── Summary ───

  const count = (table: Parameters<typeof db.$count>[0]) => db.$count(table);
  const studentCount = db.$count(
    schema.users,
    eq(schema.users.role, UserRole.Student)
  );

  console.log("\n✓ Seed complete!");
  console.log(
    `  Users: ${await count(schema.users)} (1 admin, 3 instructors, ${await studentCount} students)`
  );
  console.log(`  Courses: ${await count(schema.courses)} (1 free, 1 draft)`);
  console.log(`  Lessons: ${await count(schema.lessons)}`);
  console.log(
    `  Enrollments: ${await count(schema.enrollments)} (${completedEnrollments} completed)`
  );
  console.log(
    `  Purchases: ${await count(schema.purchases)} (incl. 2 team purchases)`
  );
  console.log(`  Coupons: ${await count(schema.coupons)}`);
  console.log(`  Lesson progress: ${await count(schema.lessonProgress)}`);
  console.log(`  Quiz attempts: ${await count(schema.quizAttempts)}`);
  console.log(`  Video watch events: ${await count(schema.videoWatchEvents)}`);
  console.log(`  Course ratings: ${await count(schema.courseRatings)}`);
  console.log(`  Lesson comments: ${await count(schema.comments)}`);
}

seed().catch(console.error);
