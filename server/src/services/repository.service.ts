const IGNORED_DIRECTORIES = [
  "node_modules/",
  ".git/",
  "dist/",
  "build/",
  "coverage/",
  ".next/",
  ".cache/",
  "vendor/",
  "target/",
];

const IGNORED_FILES = [
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
];

const SUPPORTED_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".py",
  ".java",
  ".go",
  ".cpp",
  ".c",
  ".cs",
  ".rb",
  ".php",
  ".rs",
  ".swift",
  ".kt",
  ".kts",
  ".md",
];

const IMPORTANT_CONFIG_FILES = [
  "package.json",
  "tsconfig.json",
  "jsconfig.json",
  "dockerfile",
  "docker-compose.yml",
  "docker-compose.yaml",
  "requirements.txt",
  "pom.xml",
  "go.mod",
  "cargo.toml",
  "makefile",
];

const IMPORTANT_DOCUMENTATION_FILES = [
  "readme.md",
  "contributing.md",
  "architecture.md",
  "design.md",
  "documentation.md",
  "overview.md",
];

const IMPORTANT_DIRECTORIES = [
  "src/",
  "app/",
  "lib/",
  "core/",
  "services/",
  "controllers/",
  "routes/",
  "models/",
  "components/",
  "utils/",
  "config/",
  "docs/",
  "packages/",
  "compiler/",
  "scripts/",
];

const LOWER_PRIORITY_DIRECTORIES = [
  "tests/",
  "test/",
  "__tests__/",
  "fixtures/",
  "examples/",
  "scripts/",
];

const isPathInsideDirectory = (
  path: string,
  directory: string
) => {
  return (
    path.startsWith(directory) ||
    path.includes(`/${directory}`)
  );
};

export const filterRepositoryTree = (tree: any[]) => {
  return tree.filter((item) => {
    if (item.type !== "blob") {
      return false;
    }

    const path = String(item.path).toLowerCase();
    const fileName =
      path.split("/").pop() || "";

    const isIgnoredDirectory =
      IGNORED_DIRECTORIES.some((directory) =>
        path.includes(directory)
      );

    if (isIgnoredDirectory) {
      return false;
    }

    if (IGNORED_FILES.includes(fileName)) {
      return false;
    }

    const isSupportedSourceFile =
      SUPPORTED_EXTENSIONS.some((extension) =>
        path.endsWith(extension)
      );

    const isImportantConfigFile =
      IMPORTANT_CONFIG_FILES.includes(fileName);

    return (
      isSupportedSourceFile ||
      isImportantConfigFile
    );
  });
};

export const selectRepositoryFiles = (
  files: any[],
  maxFiles = 200
) => {
  const scoredFiles = files.map((file) => {
    const path = String(file.path).toLowerCase();
    const fileName =
      path.split("/").pop() || "";

    let score = 0;

    /*
     * ------------------------------------------------
     * 1. Repository-level documentation
     * ------------------------------------------------
     */

    if (
      IMPORTANT_DOCUMENTATION_FILES.includes(
        fileName
      )
    ) {
      score += 200;
    }

    /*
     * README files anywhere in the repository
     */

    if (fileName === "readme.md") {
      score += 180;
    }

    /*
     * ------------------------------------------------
     * 2. Important configuration
     * ------------------------------------------------
     */

    if (
      IMPORTANT_CONFIG_FILES.includes(fileName)
    ) {
      score += 160;
    }

    /*
     * Root-level configuration gets an additional
     * boost because it usually describes the
     * architecture of the repository.
     */

    if (
      !path.includes("/") &&
      IMPORTANT_CONFIG_FILES.includes(fileName)
    ) {
      score += 50;
    }

    /*
     * ------------------------------------------------
     * 3. Important architectural directories
     * ------------------------------------------------
     */

    for (const directory of IMPORTANT_DIRECTORIES) {
      if (
        isPathInsideDirectory(
          path,
          directory
        )
      ) {
        score += 60;
      }
    }

    /*
     * Packages and compiler are especially important
     * for large monorepos such as React.
     */

    if (
      isPathInsideDirectory(path, "packages/")
    ) {
      score += 45;
    }

    if (
      isPathInsideDirectory(path, "compiler/")
    ) {
      score += 45;
    }

    /*
     * ------------------------------------------------
     * 4. Architecture-related filenames
     * ------------------------------------------------
     */

    const architectureKeywords = [
      "index",
      "main",
      "entry",
      "config",
      "architecture",
      "runtime",
      "compiler",
      "api",
      "core",
    ];

    for (const keyword of architectureKeywords) {
      if (
        fileName.includes(keyword)
      ) {
        score += 15;
      }
    }

    /*
     * ------------------------------------------------
     * 5. Penalize low-value files
     * ------------------------------------------------
     */

    for (
      const directory of LOWER_PRIORITY_DIRECTORIES
    ) {
      if (
        isPathInsideDirectory(
          path,
          directory
        )
      ) {
        score -= 40;
      }
    }

    /*
     * Test files are useful, but they should not
     * consume the majority of the indexing budget.
     */

    if (
      path.includes(".test.") ||
      path.includes(".spec.")
    ) {
      score -= 30;
    }

    /*
     * ------------------------------------------------
     * 6. Very large files
     * ------------------------------------------------
     */

    if (
      typeof file.size === "number" &&
      file.size > 100000
    ) {
      score -= 50;
    }

    if (
      typeof file.size === "number" &&
      file.size > 300000
    ) {
      score -= 100;
    }

    /*
     * ------------------------------------------------
     * 7. Prefer files closer to repository root
     * ------------------------------------------------
     *
     * Root-level files often contain architecture
     * and project-level information.
     */

    const depth = path.split("/").length - 1;

    if (depth === 0) {
      score += 30;
    } else if (depth === 1) {
      score += 15;
    }

    return {
      ...file,
      score,
    };
  });

  return scoredFiles
    .sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }

      /*
       * If scores are equal, prefer smaller files.
       * Smaller files generally give us more useful
       * architectural coverage per embedding.
       */

      return (
        (a.size || 0) -
        (b.size || 0)
      );
    })
    .slice(0, maxFiles)
    .map(({ score, ...file }) => file);
};