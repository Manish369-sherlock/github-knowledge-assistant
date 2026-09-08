import { addVectors } from "../../server/dist/services/vector.service.js";
import { generateEmbedding } from "../../server/dist/services/embedding.service.js";
import { searchRepository } from "../../server/dist/services/search.service.js";
import { generateRepositoryAnswer } from "../../server/dist/services/answer.service.js";

// Python Fixture
const PYTHON_REPO = "test/python-user-service";
const PYTHON_CODE = `class UserService:
    def get_user(self, user_id, include_deleted=False):
        if user_id is None:
            return None

        user = self.repository.find(user_id)

        if user is None:
            return None

        if include_deleted:
            return user

        return self.filter_deleted(user)

    def find_user(self, user_id):
        return self.get_user(user_id)
`;

// Java Fixture
const JAVA_REPO = "test/java-user-service";
const JAVA_CODE = `package com.example;

public class UserService {

    public User getUser(String userId, boolean includeDeleted) {
        if (userId == null) {
            return null;
        }

        User user = repository.find(userId);

        if (user == null) {
            return null;
        }

        if (includeDeleted) {
            return user;
        }

        return filterDeleted(user);
    }

    public User findUser(String userId) {
        return getUser(userId, false);
    }
}
`;

// Go Fixture
const GO_REPO = "test/go-web-engine";
const GO_CODE = `package engine

import "net/http"

type Engine struct {
    Handler http.Handler
}

func (engine *Engine) Run(addr ...string) (err error) {
    if len(addr) == 0 {
        return http.ListenAndServe(":8080", engine.Handler)
    }
    return http.ListenAndServe(addr[0], engine.Handler)
}

func StartServer(e *Engine) error {
    return e.Run(":3000")
}
`;

async function setupFixtures() {
  console.log("Setting up in-memory vector fixtures for Python, Java, and Go...");

  // Index Python
  const pyEmb = await generateEmbedding(PYTHON_CODE);
  await addVectors(PYTHON_REPO, [{
    id: `${PYTHON_REPO}:services/user_service.py:0`,
    repositoryId: PYTHON_REPO,
    path: "services/user_service.py",
    content: PYTHON_CODE,
    chunkIndex: 0,
    embedding: pyEmb,
  }]);

  // Index Java
  const javaEmb = await generateEmbedding(JAVA_CODE);
  await addVectors(JAVA_REPO, [{
    id: `${JAVA_REPO}:src/main/java/com/example/UserService.java:0`,
    repositoryId: JAVA_REPO,
    path: "src/main/java/com/example/UserService.java",
    content: JAVA_CODE,
    chunkIndex: 0,
    embedding: javaEmb,
  }]);

  // Index Go
  const goEmb = await generateEmbedding(GO_CODE);
  await addVectors(GO_REPO, [{
    id: `${GO_REPO}:engine/engine.go:0`,
    repositoryId: GO_REPO,
    path: "engine/engine.go",
    content: GO_CODE,
    chunkIndex: 0,
    embedding: goEmb,
  }]);

  console.log("Fixtures indexed successfully.\n");
}

async function askRepo(repo, query, history = []) {
  const sources = await searchRepository(repo, query, 5, history);
  const answer = await generateRepositoryAnswer(query, sources, history);
  return { repo, query, sources, answer };
}

function printResult(id, res) {
  console.log(`\n════════════════════════════════════════════════════════════════════════`);
  console.log(`▶ ${id}: "${res.query}" [${res.repo}]`);
  console.log(`  Sources (${res.sources.length}): ${res.sources.map(s => `${s.path} chunk${s.chunkIndex}`).join(", ") || "NONE"}`);
  console.log(`  Answer:\n${res.answer.split("\n").map(l => "    " + l).join("\n")}`);
}

async function runTests() {
  await setupFixtures();

  let passCount = 0;
  let failCount = 0;
  const assertions = [];

  function check(id, condition, description) {
    if (condition) {
      passCount++;
      assertions.push({ id, status: "PASS", description });
    } else {
      failCount++;
      assertions.push({ id, status: "FAIL", description });
      console.error(`❌ FAIL: [${id}] ${description}`);
    }
  }

  console.log("\n==================================================");
  console.log("2. PYTHON TESTS");
  console.log("==================================================");

  const py1 = await askRepo(PYTHON_REPO, "Where is get_user defined?");
  printResult("PY-1", py1);
  check("PY-1a", py1.sources.length > 0 && py1.sources[0].path === "services/user_service.py", "PY-1 returns correct file");
  check("PY-1b", py1.answer.includes("get_user") && py1.answer.includes("def get_user"), "PY-1 shows def get_user declaration");

  const py2 = await askRepo(PYTHON_REPO, "What parameters does get_user take?");
  printResult("PY-2", py2);
  check("PY-2a", py2.answer.includes("self") && py2.answer.includes("user_id") && py2.answer.includes("include_deleted"), "PY-2 extracts Python parameters");
  check("PY-2b", !py2.answer.includes("hook: Hook") && !py2.answer.includes("updateReducerImpl"), "PY-2 contains no React text");

  const py3 = await askRepo(PYTHON_REPO, "What does get_user do?");
  printResult("PY-3", py3);
  check("PY-3a", py3.sources.length > 0, "PY-3 retrieves source context");
  check("PY-3b", !py3.answer.includes("Fiber") && !py3.answer.includes("updateReducerImpl"), "PY-3 contains no React text");

  const py4 = await askRepo(PYTHON_REPO, "Explain the flow of get_user.");
  printResult("PY-4", py4);
  check("PY-4a", py4.answer.includes("```") && (py4.answer.includes("get_user") || py4.answer.includes("find")), "PY-4 explains flow of get_user");
  check("PY-4b", !py4.answer.includes("Fiber") && !py4.answer.includes("updateReducerImpl") && !py4.answer.includes("renderLanes"), "PY-4 contains no React Fiber text");

  const py5 = await askRepo(PYTHON_REPO, "What happens when user_id is None?");
  printResult("PY-5", py5);
  check("PY-5a", py5.answer.includes("None") && py5.answer.includes("user_id"), "PY-5 extracts user_id is None branch");
  check("PY-5b", !py5.answer.includes("baseQueue") && !py5.answer.includes("updateReducerImpl"), "PY-5 contains no baseQueue React text");

  const py6 = await askRepo(PYTHON_REPO, "Where is get_user called?");
  printResult("PY-6", py6);
  check("PY-6a", py6.answer.includes("find_user"), "PY-6 identifies find_user caller");
  check("PY-6b", !py6.answer.includes("updateReducer") && !py6.answer.includes("rerenderOptimistic"), "PY-6 has no React callers");

  const py7 = await askRepo(PYTHON_REPO, "Where is completelyUnknownFunction999 defined?");
  printResult("PY-7", py7);
  check("PY-7a", py7.sources.length === 0 || py7.answer.toLowerCase().includes("could not find"), "PY-7 reports not found without hallucinating");

  console.log("\n==================================================");
  console.log("3. JAVA TESTS");
  console.log("==================================================");

  const ja1 = await askRepo(JAVA_REPO, "Where is getUser defined?");
  printResult("JA-1", ja1);
  check("JA-1a", ja1.sources.length > 0 && ja1.sources[0].path === "src/main/java/com/example/UserService.java", "JA-1 returns correct file");
  check("JA-1b", ja1.answer.includes("getUser"), "JA-1 shows getUser declaration");

  const ja2 = await askRepo(JAVA_REPO, "What parameters does getUser take?");
  printResult("JA-2", ja2);
  check("JA-2a", ja2.answer.includes("userId") && ja2.answer.includes("includeDeleted"), "JA-2 extracts Java parameters");
  check("JA-2b", !ja2.answer.includes("hook: Hook") && !ja2.answer.includes("updateReducerImpl"), "JA-2 contains no React text");

  const ja3 = await askRepo(JAVA_REPO, "What does getUser do?");
  printResult("JA-3", ja3);
  check("JA-3a", ja3.sources.length > 0, "JA-3 retrieves source context");
  check("JA-3b", !ja3.answer.includes("Fiber") && !ja3.answer.includes("updateReducerImpl"), "JA-3 contains no React text");

  const ja4 = await askRepo(JAVA_REPO, "Explain the flow of getUser.");
  printResult("JA-4", ja4);
  check("JA-4a", ja4.answer.includes("```") && ja4.answer.includes("getUser"), "JA-4 explains flow of getUser");
  check("JA-4b", !ja4.answer.includes("Fiber") && !ja4.answer.includes("updateReducerImpl"), "JA-4 contains no React Fiber text");

  const ja5 = await askRepo(JAVA_REPO, "What happens when userId is null?");
  printResult("JA-5", ja5);
  check("JA-5a", ja5.answer.includes("null") && ja5.answer.includes("userId"), "JA-5 extracts userId == null branch");
  check("JA-5b", !ja5.answer.includes("baseQueue") && !ja5.answer.includes("updateReducerImpl"), "JA-5 contains no baseQueue React text");

  const ja6 = await askRepo(JAVA_REPO, "Where is getUser called?");
  printResult("JA-6", ja6);
  check("JA-6a", ja6.answer.includes("findUser"), "JA-6 identifies findUser caller");
  check("JA-6b", !ja6.answer.includes("updateReducer"), "JA-6 has no React callers");

  const ja7 = await askRepo(JAVA_REPO, "Where is completelyUnknownJavaMethod999 defined?");
  printResult("JA-7", ja7);
  check("JA-7a", ja7.sources.length === 0 || ja7.answer.toLowerCase().includes("could not find"), "JA-7 reports not found without hallucinating");

  console.log("\n==================================================");
  console.log("4. GO TESTS");
  console.log("==================================================");

  const go1 = await askRepo(GO_REPO, "Where is Run defined?");
  printResult("GO-1", go1);
  check("GO-1a", go1.sources.length > 0 && go1.sources[0].path === "engine/engine.go", "GO-1 returns correct file");
  check("GO-1b", go1.answer.includes("Run"), "GO-1 shows Run declaration");

  const go2 = await askRepo(GO_REPO, "What parameters does Run take?");
  printResult("GO-2", go2);
  check("GO-2a", go2.answer.includes("addr"), "GO-2 extracts Go parameter");
  check("GO-2b", !go2.answer.includes("hook: Hook"), "GO-2 contains no React text");

  const go3 = await askRepo(GO_REPO, "Where is Run called?");
  printResult("GO-3", go3);
  check("GO-3a", go3.answer.includes("StartServer"), "GO-3 identifies StartServer caller");
  check("GO-3b", !go3.answer.includes("updateReducer"), "GO-3 has no React callers");

  const go4 = await askRepo(GO_REPO, "Explain the flow of Run.");
  printResult("GO-4", go4);
  check("GO-4a", go4.answer.includes("```") && go4.answer.includes("Run"), "GO-4 explains flow of Run");
  check("GO-4b", !go4.answer.includes("Fiber"), "GO-4 contains no React Fiber text");

  console.log("\n==================================================");
  console.log("RESULTS SUMMARY");
  console.log("==================================================");
  for (const a of assertions) {
    console.log(`  ${a.status === "PASS" ? "✅" : "❌"} [${a.id}] ${a.description}`);
  }
  console.log(`\nTotal: ${assertions.length} | Passed: ${passCount} | Failed: ${failCount}`);

  if (failCount > 0) {
    process.exit(1);
  }
}

runTests().catch(err => {
  console.error("Test execution error:", err);
  process.exit(1);
});
