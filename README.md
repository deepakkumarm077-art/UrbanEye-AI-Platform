# UrbanEye AI – AI-Powered Civic Intelligence Platform

**See. Detect. Report. Resolve.**

UrbanEye AI is an AI-powered CivicTech platform designed to help citizens report urban infrastructure problems and help administrators monitor, prioritize, and manage civic complaints.

The platform combines AI-powered image analysis, machine learning-based severity assessment, geospatial visualization, and a multilingual Retrieval-Augmented Generation (RAG) assistant.

> **Project status:** Independent CivicTech prototype. UrbanEye AI is not an officially authorized or integrated GHMC platform.

## Key Features

### 1. Citizen Portal
- Secure Google authentication with verified email.
- Submit civic complaints with descriptions, images, and location details.
- Track complaint status and resolution progress.
- Access a multilingual AI assistant in English, Hindi, and Telugu.

### 2. AI-Powered Civic Issue Detection
- Analyze uploaded civic issue images using Gemini Vision.
- Identify infrastructure problems such as:
  - Potholes and damaged roads
  - Overflowing garbage
  - Broken streetlights
  - Water leakage
  - Blocked drainage
- Support severity assessment and complaint prioritization.

### 3. Smart Complaint Management
- Centralized administrator dashboard.
- Complaint monitoring and priority-based triage.
- GPS-based complaint mapping.
- Department assignment and field officer management.
- Complaint lifecycle tracking:
  `Submitted → Verified → Assigned → In Progress → Resolved`

### 4. Municipal Department Management

The platform supports six standardized departments:

1. Roads and Engineering
2. Sanitation and Solid Waste Management
3. Streetlights and Electrical
4. Water Supply
5. Drainage and Sewerage
6. Other Civic Services

Administrators can manage field officers, assign complaints, and monitor workloads.

### 5. Multilingual RAG-Based AI Assistant

The AI assistant provides answers grounded in the UrbanEye AI knowledge base.

**RAG architecture:**
1. Knowledge document ingestion
2. Text chunking and preprocessing
3. Server-side embedding generation
4. Semantic similarity retrieval
5. Strict structured response generation
6. Citation and grounding validation

**AI models:**
- Embeddings: `gemini-embedding-2` (768 dimensions)
- Primary generation: `gemini-4-hydrogen`
- Fallback generation: `gemini-3.1-flash-lite`

Automatic model fallback is restricted to transient HTTP 503 model-overload errors. It does not bypass quota, authentication, permission, or invalid-request errors.

**Grounding safeguards:**
- Similarity-based retrieval filtering
- Retrieved-context-only generation
- Citation ID validation
- Out-of-scope question rejection
- Knowledge-missing responses
- English, Hindi, and Telugu support

### 6. Security
- Firebase Authentication.
- Verified-email requirement.
- Role-based administrator authorization.
- Backend Firebase token verification.
- Firestore security rules.
- Protected administrator APIs.
- Citizen complaint ownership validation.
- Server-side AI API key handling.
- Personal information filtering in RAG ingestion.

## Technology Stack

| Area | Technologies |
|---|---|
| Frontend | React, TypeScript, Vite |
| Backend | Node.js, Express |
| Database | Firebase Cloud Firestore |
| Authentication | Firebase Authentication |
| File Storage | Firebase Storage |
| Generative AI | Google Gemini API |
| Embeddings | gemini-embedding-2 |
| AI Architecture | Retrieval-Augmented Generation (RAG) |
| Geospatial Features | GPS and map-based visualization |
| Build and Testing | TypeScript, Vite, Node.js test runner |

## System Architecture

```text
                 CITIZEN
                    |
                    v
             URBANEYE AI WEB APP
                    |
          +---------+----------+
          |                    |
          v                    v
     AUTHENTICATION       CIVIC REPORTING
          |                    |
          v                    v
     FIREBASE AUTH       IMAGE + LOCATION
                               |
                               v
                       GEMINI VISION AI
                               |
                               v
                      ISSUE CLASSIFICATION
                               |
                               v
                     SEVERITY ASSESSMENT
                               |
                               v
                       FIRESTORE DATABASE
                               |
                               v
                       ADMIN DASHBOARD
                               |
                               v
                     DEPARTMENT ASSIGNMENT
                               |
                               v
                       FIELD OFFICER
                               |
                               v
                       STATUS UPDATES
                               |
                               v
                         CITIZEN
```

### RAG Assistant Architecture

```text
Knowledge Documents
        |
        v
Document Ingestion
        |
        v
Text Chunking
        |
        v
Gemini Embeddings
        |
        v
Firestore Knowledge Base
        |
        v
User Question
        |
        v
Query Embedding
        |
        v
Semantic Retrieval
        |
        v
Similarity Validation
        |
        v
Gemini Response Generation
        |
        v
Citation and Grounding Checks
        |
        v
Multilingual Answer
```

## Repository Structure

The following is a suggested structure. Adjust it to match the actual files in your exported project.

```text
UrbanEye-AI/
│
├── src/
│   ├── components/
│   │   ├── admin/
│   │   └── citizen/
│   ├── services/
│   └── ...
│
├── server/
│   ├── ragService.ts
│   ├── geminiErrorHandler.ts
│   ├── ragFallback.test.ts
│   └── server.ts
│
├── public/
├── firestore.rules
├── package.json
├── README.md
└── .gitignore
```

## Testing and Verification

The latest RAG implementation verification reported:

- 8/8 automated fallback tests passed.
- TypeScript check completed successfully.
- Vite production build completed successfully.
- English, Hindi, and Telugu live RAG tests returned grounded responses.
- Primary-model 503 recovery through the fallback model was verified.
- 11 unique active knowledge documents.
- 23 active chunks.
- 23/23 valid 768-dimensional embeddings.

These are implementation verification results, not a claim that every production workflow has been independently tested.

## Installation and Setup

### Prerequisites
- Node.js
- npm
- Firebase project
- Google Gemini API key

### 1. Clone the repository

```bash
git clone YOUR_GITHUB_REPOSITORY_URL
cd UrbanEye-AI
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment variables

Create a local `.env` file using the variable names required by your application.

Example placeholders:

```env
GEMINI_API_KEY=your_gemini_api_key
FIREBASE_PROJECT_ID=your_firebase_project_id
```

Do not commit real API keys, service account credentials, or private environment files.

### 4. Start development

```bash
npm run dev
```

Use the actual scripts defined in `package.json` for backend startup and testing.

## Future Enhancements

- Advanced civic issue analytics.
- Improved geospatial hotspot identification.
- Predictive complaint resolution analytics.
- More regional language support.
- Municipal system integration subject to official authorization.
- Production monitoring and performance optimization.

## Project Information

**Project:** UrbanEye AI  
**Domain:** Smart Cities and Urban Governance (CivicTech)  
**Focus:** Artificial Intelligence, Machine Learning, Computer Vision, Generative AI, RAG, and Geospatial Analytics.

**Live Preview:** https://urbaneye-ai.ai.studio/

---

*UrbanEye AI aims to make urban infrastructure reporting more accessible, intelligent, and transparent through AI-powered civic technology.*
