## Backend Workflow

The backend implements a multi-agent workflow that guides users through the creation, review, refinement, and finalization of professionally formatted Operational Excellence (OE) documents. The workflow combines reference-file analysis, multi-turn information collection, document generation, automated quality review, and user feedback. This multi agent system contains 3 agents: analysis, writer, reviewer.

### 1. Load Reference Files

When an OE document session begins, the backend loads the reference files provided by the user from the designated **Azure Blob Storage container**. The files, along with the predefined OE document writing instructions and required document structure, are made available to the Analysis Agent.

### 2. Analyze Information Sufficiency

The **Analysis Agent** reviews all available reference files and the OE document writing instructions to determine whether sufficient information is available to produce the required OE document.

The Analysis Agent operates as a multi-turn conversational agent and supports iterative information collection.

- **If sufficient information is available:**  
  The Analysis Agent completes its analysis and hands the collected information and relevant reference materials to the Writer Agent.

- **If information is insufficient:**  
  The Analysis Agent identifies the missing or unclear information and asks the user targeted questions to obtain the required information. The user may provide additional information through the chat or upload additional reference files.

Whenever the user provides new information or files, the Analysis Agent reassesses the complete set of available information and determines whether it is now sufficient to proceed.

The information-collection cycle continues until either:

1. The Analysis Agent determines that sufficient information is available; or
2. The maximum number of information-collection rounds is reached (**MAX = 5**).

If the maximum of five rounds is reached without obtaining sufficient information, the Analysis Agent hands the collected information to the Writer Agent anyway. It explicitly identifies the remaining missing information and indicates which OE document section(s) or session(s) may be affected by the missing information. The Writer Agent uses this information to draft the document while avoiding unsupported assumptions.

### 3. OE Document Composition

The **Writer Agent** receives the analyzed reference information, user-provided information, identified information gaps, and OE document writing instructions.

The Writer Agent generates a draft OE document according to the predefined:

- OE document structure
- Formatting requirements
- Content requirements
- Writing guidelines
- Available evidence and reference information

The Writer Agent must distinguish between information supported by the reference materials and information that remains unavailable. It should not invent unsupported facts.

### 4. Automated Document Review

The generated draft is passed to the **Reviewer Agent**.

The Reviewer Agent evaluates the document against the predefined OE document quality criteria and determines whether the draft meets the required standard.

- **If the draft meets the criteria:**  
  The draft is presented to the user for review and confirmation.

- **If the draft does not meet the criteria:**  
  The Reviewer Agent provides specific refinement guidance to the Writer Agent. The Writer Agent then revises the document based on the review feedback.

The automated review-and-rewrite cycle is limited to **two rewrite attempts (MAX = 2)**.

### 5. User Review and Refinement

After the document passes the automated review, the draft is presented to the user.

The user can:

- **Confirm the draft:** Proceed to final document generation.
- **Request refinement:** Provide additional information, corrections, or requested changes through the chat.

When the user requests refinement, the workflow returns to the **Analysis Agent**. The Analysis Agent reassesses whether the newly provided information is sufficient to support the requested refinement.

The workflow then proceeds through the appropriate downstream steps again:

**Analysis → Writer → Reviewer → User Review**

This allows the user to iteratively improve the OE document while maintaining the same controlled workflow.

### 6. Final PDF Generation

When the user confirms that the draft is satisfactory, the backend generates the final professionally formatted **PDF document** based on the approved draft.

The generated PDF is stored or made available through the application, and the user receives a **downloadable file**.

### Overall Workflow

```text
User Uploads Reference Files
            |
            v
   Azure Blob Storage
            |
            v
      Analysis Agent
            |
            v
   Is information sufficient?
        /           \
      No             Yes
      |               |
      v               v
Ask User Questions   Writer Agent
      |               |
      |               v
Upload files /       OE Draft
Chat information      |
      |               v
      +---------> Reviewer Agent
                      |
               Meets criteria?
                  /       \
                No         Yes
                |           |
                v           v
       Refinement guidance  User Review
                |           |
                v      +-----+-----+
          Writer Rewrite  |       |
                |       Confirm  Refine
                |         |       |
                |         v       v
                +------> PDF   Analysis Agent
                          |       |
                          v       +----> repeat workflow
                    Download
```

### Key Workflow Controls

| Control | Purpose |
|---|---|
| **MAX_INFO_ROUNDS = 5** | Limits the number of conversational information-collection rounds |
| **MAX_REWRITES = 2** | Limits automated Writer/Reviewer revision cycles |
| **Analysis Agent** | Determines information sufficiency and identifies gaps |
| **Writer Agent** | Generates and revises the OE document |
| **Reviewer Agent** | Evaluates the document against predefined quality criteria |
| **User Review** | Provides the final human approval and refinement loop |
| **Azure Blob Storage** | Stores and provides access to uploaded reference files |
| **PDF Generator** | Produces the final downloadable OE document |

The key design principle is that **the Analysis Agent controls information sufficiency, the Writer Agent controls document composition, the Reviewer Agent controls document quality, and the user retains final control over the approved document**.