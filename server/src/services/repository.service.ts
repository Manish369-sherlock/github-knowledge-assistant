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
  "out/",
  "storybook-static/",
  "**snapshots**/",
  "generated/",
  "fixtures/",
  "examples/",
  "devtools-shell/",
  "react-devtools-shell/",
  "**tests**/",
  "tests/",
  "test/",
  "mocks/",
];

const IGNORED_FILES = [
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  ".env",
  ".env.local",
  ".env.production",
  ".env.development",
  ".ds_store",
  "thumbs.db",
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
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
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
  "packages/",
  "compiler/",
];

const LOWER_PRIORITY_DIRECTORIES = [
  "scripts/",
  "docs/",
];

const isSourceCodeFile = (path: string) =>
  SUPPORTED_EXTENSIONS.some(
    (extension) =>
      extension !== ".md" &&
      path.endsWith(extension)
  );

const isDocumentationFile = (path: string) =>
  path.endsWith(".md");

const isPathInsideDirectory = (
  path: string,
  directory: string
) => {
  return (
    path.startsWith(directory) ||
    path.includes(`/${directory}`)
  );
};

/**
 * Files that should be indexed whenever they exist.
 *
 * These are particularly important for repository
 * architecture and implementation questions.
 */
const MANDATORY_ARCHITECTURE_PATTERNS = [
  "index",
  "main",
  "app",
  "core",
  "server",
  "lib",
  "mod",
  "engine",
  "client",
  "router",
  "routes",
  "config",
  "entry",
  "runtime",
  "reconciler",
  "service",
  "controller",
  "hook",
  "fiber",
];

/**
 * Determine whether a file is an important
 * architectural implementation file.
 */
const isMandatoryArchitectureFile = (
  path: string
) => {
  const normalizedPath = path.toLowerCase();
  const fileName =
    normalizedPath.split("/").pop() || "";

  return MANDATORY_ARCHITECTURE_PATTERNS.some(
    (pattern) => {
      if (pattern === "index") {
        // Only consider top/module-level index files mandatory
        const depth = path.split("/").length - 1;
        return fileName.includes("index") && depth <= 4;
      }
      return fileName.includes(pattern);
    }
  );
};

const getSourceArea = (path: string) => {
  const parts = path.split("/");

  if (
    parts[0] === "packages" &&
    parts[1]
  ) {
    return `packages/${parts[1]}`;
  }

  if (
    parts[0] === "compiler" &&
    parts[1]
  ) {
    return `compiler/${parts[1]}`;
  }

  return parts[0] || path;
};

const selectDiverseSourceFiles = (
  files: Array<{ path: string }>,
  limit: number
) => {
  const filesByArea = new Map<
    string,
    typeof files
  >();

  for (const file of files) {
    const area = getSourceArea(file.path);

    const areaFiles =
      filesByArea.get(area) ?? [];

    areaFiles.push(file);

    filesByArea.set(
      area,
      areaFiles
    );
  }

  const selected: typeof files = [];

  let offset = 0;

  while (selected.length < limit) {
    let addedFile = false;

    for (
      const areaFiles of filesByArea.values()
    ) {
      const file = areaFiles[offset];

      if (
        file &&
        selected.length < limit
      ) {
        selected.push(file);
        addedFile = true;
      }
    }

    if (!addedFile) {
      break;
    }

    offset++;
  }

  return selected;
};

export const filterRepositoryTree = (
  tree: any[]
) => {
  return tree.filter((item) => {
    if (item.type !== "blob") {
      return false;
    }

    const path = String(
      item.path
    ).toLowerCase();

    const fileName =
      path.split("/").pop() || "";

    /*
     * Ignore directories.
     */
    const isIgnoredDirectory =
      IGNORED_DIRECTORIES.some(
        (directory) =>
          path.includes(directory)
      );

    if (isIgnoredDirectory) {
      return false;
    }

    /*
     * Ignore lock files.
     */
    if (
      IGNORED_FILES.includes(fileName)
    ) {
      return false;
    }

    /*
     * Ignore generated/minified/binary files.
     */
    if (
      fileName.endsWith(".min.js") ||
      fileName.endsWith(".min.css") ||
      fileName.endsWith(".map") ||
      fileName.endsWith(".d.ts.map") ||
      fileName.endsWith(".tsbuildinfo") ||
      fileName.endsWith(".bundle.js") ||
      fileName.endsWith(".pyc") ||
      fileName.endsWith(".pyo") ||
      fileName.endsWith(".class") ||
      fileName.endsWith(".o") ||
      fileName.endsWith(".obj") ||
      fileName.endsWith(".wasm") ||
      fileName.endsWith(".dll") ||
      fileName.endsWith(".dylib") ||
      fileName.endsWith(".so") ||
      fileName.endsWith(".exe")
    ) {
      return false;
    }

    /*
     * Ignore test/spec files.
     */
    if (
      fileName.includes(".test.") ||
      fileName.includes(".spec.") ||
      fileName.includes("_test.") ||
      fileName.includes(".stories.")
    ) {
      return false;
    }

    /*
     * Ignore test directories that weren't
     * caught above.
     */
    if (
      path.includes("/__tests__/") ||
      path.includes("/tests/") ||
      path.includes("/test/") ||
      path.includes("/fixtures/")
    ) {
      return false;
    }

    const isSupportedSourceFile =
      SUPPORTED_EXTENSIONS.some(
        (extension) =>
          path.endsWith(extension)
      );

    const isImportantConfigFile =
      IMPORTANT_CONFIG_FILES.includes(
        fileName
      );

    return (
      isSupportedSourceFile ||
      isImportantConfigFile
    );
  });
};

export const selectRepositoryFiles = (
  files: any[],
  maxFiles = 100
) => {
  const scoredFiles = files.map(
    (file) => {
      const path = String(
        file.path
      ).toLowerCase();

      const fileName =
        path.split("/").pop() || "";

      const isSourceFile =
        isSourceCodeFile(path);

      const isDocumentation =
        isDocumentationFile(path);

      const isMandatory =
        isMandatoryArchitectureFile(
          path
        );

      let score = 0;

      /*
       * ------------------------------------------------
       * 1. Mandatory architecture files
       * ------------------------------------------------
       *
       * These receive a very large score so they
       * survive repository-wide selection.
       */
      if (isMandatory) {
        score += 1000;
      }

      /*
       * ------------------------------------------------
       * 2. Source code
       * ------------------------------------------------
       */
      if (isSourceFile) {
        score += 200;
      }

      /*
       * Important implementation names.
       */
      if (
        fileName.includes("hook")
      ) {
        score += 100;
      }

      if (
        fileName.includes("runtime")
      ) {
        score += 80;
      }

      if (
        fileName.includes("reconciler")
      ) {
        score += 80;
      }

      if (
        fileName.includes("fiber")
      ) {
        score += 60;
      }

      /*
       * ------------------------------------------------
       * 3. Important directories
       * ------------------------------------------------
       */
      for (
        const directory of
          IMPORTANT_DIRECTORIES
      ) {
        if (
          isPathInsideDirectory(
            path,
            directory
          )
        ) {
          score += 50;
        }
      }

      /*
       * React monorepo areas.
       */
      if (
        path.startsWith("packages/")
      ) {
        score += 60;
      }

      if (
        path.startsWith("compiler/")
      ) {
        score += 60;
      }

      /*
       * ------------------------------------------------
       * 4. Configuration
       * ------------------------------------------------
       */
      if (
        IMPORTANT_CONFIG_FILES.includes(
          fileName
        )
      ) {
        score += 180;
      }

      if (
        !path.includes("/") &&
        IMPORTANT_CONFIG_FILES.includes(
          fileName
        )
      ) {
        score += 80;
      }

      /*
       * ------------------------------------------------
       * 5. Documentation
       * ------------------------------------------------
       */
      if (
        IMPORTANT_DOCUMENTATION_FILES.includes(
          fileName
        )
      ) {
        score += 120;
      }

      if (
        fileName === "readme.md"
      ) {
        score += 100;
      }

      if (isDocumentation) {
        score -= 50;
      }

      /*
       * ------------------------------------------------
       * 6. Architecture keywords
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
        "server",
        "client",
      ];

      for (
        const keyword of
          architectureKeywords
      ) {
        if (
          fileName.includes(keyword)
        ) {
          score += 15;
        }
      }

      /*
       * ------------------------------------------------
       * 7. Penalize low-value areas
       * ------------------------------------------------
       */
      for (
        const directory of
          LOWER_PRIORITY_DIRECTORIES
      ) {
        if (
          isPathInsideDirectory(
            path,
            directory
          )
        ) {
          score -= 30;
        }
      }

      /*
       * ------------------------------------------------
       * 8. Large files
       * ------------------------------------------------
       */
      if (
        typeof file.size === "number"
      ) {
        if (file.size > 100_000) {
          score -= 50;
        }

        if (file.size > 300_000) {
          score -= 100;
        }

        if (file.size > 500_000) {
          score -= 150;
        }
      }

      /*
       * ------------------------------------------------
       * 9. Repository depth
       * ------------------------------------------------
       */
      const depth =
        path.split("/").length - 1;

      if (depth === 0) {
        score += 30;
      } else if (depth === 1) {
        score += 15;
      }

      return {
        ...file,
        score,
        isSourceFile,
        isMandatory,
      };
    }
  );

  const sortedFiles =
    scoredFiles.sort(
      (a, b) => {
        if (
          b.score !== a.score
        ) {
          return (
            b.score -
            a.score
          );
        }

        return (
          (a.size || 0) -
          (b.size || 0)
        );
      }
    );

  /*
   * ------------------------------------------------
   * Reserve mandatory architecture files FIRST.
   * ------------------------------------------------
   */
  const mandatoryFiles =
    sortedFiles.filter(
      (file) =>
        file.isMandatory
    );

  /*
   * Avoid duplicate files.
   */
  const mandatoryUnique =
    Array.from(
      new Map(
        mandatoryFiles.map(
          (file) => [
            file.path,
            file,
          ]
        )
      ).values()
    );

  /*
   * Cap mandatory architecture files to at most 40% of maxFiles budget
   * to guarantee that diverse source code files across packages/src are selected.
   */
  const maxMandatory = Math.min(
    Math.floor(maxFiles * 0.40),
    mandatoryUnique.length
  );

  const selectedMandatory =
    mandatoryUnique
      .slice(0, maxMandatory);

  /*
   * Remaining budget.
   */
  const remainingBudget =
    Math.max(
      0,
      maxFiles -
        selectedMandatory.length
    );

  /*
   * Remove mandatory files from the
   * normal source pool.
   */
  const remainingSourceFiles =
    sortedFiles.filter(
      (file) =>
        file.isSourceFile &&
        !selectedMandatory.some(
          (selected) =>
            selected.path ===
            file.path
        )
    );

  const supportFileBudget =
    Math.min(
      10,
      Math.max(
        3,
        Math.floor(
          remainingBudget * 0.1
        )
      )
    );

  const sourceBudget =
    Math.max(
      0,
      remainingBudget -
        supportFileBudget
    );

  /*
   * Diverse source selection.
   */
  const selectedSourceFiles =
    selectDiverseSourceFiles(
      remainingSourceFiles,
      sourceBudget
    );

  /*
   * Support files.
   */
  const supportFiles =
    sortedFiles
      .filter(
        (file) =>
          !file.isSourceFile &&
          !selectedMandatory.some(
            (selected) =>
              selected.path ===
              file.path
          )
      )
      .slice(
        0,
        supportFileBudget
      );

  /*
   * Final result with backfill if budget remains.
   */
  const combined = [
    ...selectedMandatory,
    ...selectedSourceFiles,
    ...supportFiles,
  ];

  if (combined.length < maxFiles && mandatoryUnique.length > selectedMandatory.length) {
    const remainingMandatory = mandatoryUnique.filter(
      (m) => !combined.some((c) => c.path === m.path)
    );
    combined.push(...remainingMandatory.slice(0, maxFiles - combined.length));
  }

  const selected = combined
    .sort(
      (a, b) =>
        b.score - a.score
    )
    .slice(0, maxFiles);

  /*
   * Log important files so you can verify
   * that architectural files were actually
   * selected.
   */
  console.log(
    "Mandatory architecture files selected:"
  );

  for (
    const file of selectedMandatory
  ) {
    console.log(
      `  ✓ ${file.path}`
    );
  }

  return selected.map(
    ({
      score,
      isSourceFile,
      isMandatory,
      ...file
    }) => file
  );
};

export interface SelectionResult {
  selectedFiles: any[];
  totalCandidateFiles: number;
  selectedCount: number;
  skippedCount: number;
  isTruncated: boolean;
}

/**
 * Select files with coverage statistics.
 */
export const selectRepositoryFilesWithStats = (
  files: any[],
  maxFiles = 120
): SelectionResult => {
  const selected = selectRepositoryFiles(files, maxFiles);
  return {
    selectedFiles: selected,
    totalCandidateFiles: files.length,
    selectedCount: selected.length,
    skippedCount: Math.max(0, files.length - selected.length),
    isTruncated: files.length > selected.length,
  };
};