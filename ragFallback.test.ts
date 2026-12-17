import test from 'node:test';
import assert from 'node:assert/strict';
import { ThinkingLevel } from '@google/genai';
import {
  answerWithStrictRag,
  invalidateRagCache,
  RAG_EMBEDDING_DIMENSIONS,
  RAG_EMBEDDING_MODEL,
  RAG_FALLBACK_GENERATION_MODEL,
  RAG_GENERATION_MODEL,
  RagFirestoreConfig,
} from './ragService.ts';
import {
  buildChatAssistantErrorResponse,
  classifyGeminiError,
  FRIENDLY_GENERIC_UNAVAILABLE_MESSAGES,
  FRIENDLY_QUOTA_MESSAGES,
} from './geminiErrorHandler.ts';

const TEST_CONFIG: RagFirestoreConfig = {
  projectId: 'test-urbaneye-project',
  firestoreDatabaseId: 'test-db',
  apiKey: 'public-firebase-key',
};

function makeNormalized768Vector(seed = 1): number[] {
  const vec = new Array(RAG_EMBEDDING_DIMENSIONS).fill(0);
  vec[0] = seed;
  vec[1] = 0.5;
  const mag = Math.sqrt(vec.reduce((sum, v) => sum + v * v, 0));
  return vec.map((v) => v / mag);
}

function makeFirestoreChunkRow(id: string, title: string, content: string) {
  const emb = makeNormalized768Vector(1);
  return {
    document: {
      name: `projects/test/databases/test-db/documents/rag_chunks/${id}`,
      fields: {
        id: { stringValue: id },
        documentId: { stringValue: `doc-${id}` },
        documentTitle: { stringValue: title },
        category: { stringValue: 'ghmc_sla' },
        department: { stringValue: 'Roads and Engineering' },
        source: { stringValue: 'UrbanEye AI Verified Docs' },
        chunkIndex: { integerValue: '0' },
        content: { stringValue: content },
        embedding: {
          arrayValue: {
            values: emb.map((n) => ({ doubleValue: n })),
          },
        },
        embeddingModel: { stringValue: RAG_EMBEDDING_MODEL },
        active: { booleanValue: true },
        createdByUid: { stringValue: 'admin-uid' },
        createdAt: { stringValue: '2026-01-01T00:00:00.000Z' },
        updatedAt: { stringValue: '2026-01-01T00:00:00.000Z' },
      },
    },
  };
}

function withMockedFirestoreFetch<T>(fn: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes(':runQuery')) {
      return new Response(
        JSON.stringify([
          makeFirestoreChunkRow(
            'chunk-pothole-1',
            'Civic Issue Reporting Guide',
            'Citizens report potholes by uploading a photograph and GPS coordinates in UrbanEye AI to receive a tracking ID.'
          ),
          makeFirestoreChunkRow(
            'chunk-water-2',
            'HMWS&SB Water Supply SLA',
            'Drinking water pipeline leaks are handled by the Water Supply department under HMWS&SB 155313 SLA.'
          ),
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/rag_settings/default')) {
      return new Response(JSON.stringify({}), { status: 404 });
    }
    throw new Error(`Unexpected fetch URL in test: ${url}`);
  }) as typeof fetch;

  invalidateRagCache('test_isolation');
  return fn().finally(() => {
    globalThis.fetch = originalFetch;
    invalidateRagCache('test_cleanup');
  });
}

function makeMockEmbeddingClient(generateContentFn: (req: any) => Promise<any>) {
  const calls: any[] = [];
  const embedModels: string[] = [];
  const mockAi = {
    models: {
      embedContent: async (req: any) => {
        embedModels.push(req.model);
        return {
          embeddings: [{ values: makeNormalized768Vector(1) }],
        };
      },
      generateContent: async (req: any) => {
        calls.push(req);
        return await generateContentFn(req);
      },
    },
  } as any;
  return { mockAi, calls, embedModels };
}

function make503Error() {
  return Object.assign(
    new Error(
      JSON.stringify({
        error: {
          code: 503,
          message:
            'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.',
          status: 'UNAVAILABLE',
        },
      })
    ),
    { status: 503 }
  );
}

function make429Error(fakeKey: string) {
  return Object.assign(
    new Error(
      JSON.stringify({
        error: {
          code: 429,
          message: `You exceeded your current quota. metric: generate_content_free_tier_requests, key: ${fakeKey}`,
          status: 'RESOURCE_EXHAUSTED',
        },
      })
    ),
    { status: 429 }
  );
}

function makeAuthError(fakeKey: string) {
  return Object.assign(
    new Error(
      JSON.stringify({
        error: {
          code: 403,
          message: `API key not valid. Please pass a valid API key. key=${fakeKey}`,
          status: 'PERMISSION_DENIED',
        },
      })
    ),
    { status: 403 }
  );
}

test('1. Primary model (gemini-4-hydrogen) succeeds without invoking fallback', async () => {
  await withMockedFirestoreFetch(async () => {
    const { mockAi, calls, embedModels } = makeMockEmbeddingClient(async (req) => {
      assert.equal(req.model, RAG_GENERATION_MODEL);
      assert.equal(req.config.thinkingConfig.thinkingLevel, ThinkingLevel.LOW);
      assert.equal(req.config.responseMimeType, 'application/json');
      assert.ok(req.config.responseSchema?.properties?.citedChunkIds);
      return {
        text: JSON.stringify({
          inScope: true,
          answerStatus: 'grounded',
          answer: 'Upload a photo and GPS coordinates in UrbanEye AI to report a pothole.',
          citedChunkIds: ['chunk-pothole-1'],
          reason: 'Supported by chunk-pothole-1',
        }),
      };
    });

    const res = await answerWithStrictRag({
      config: TEST_CONFIG,
      ai: mockAi,
      message: 'How can I report a pothole?',
      language: 'en',
    });

    assert.equal(embedModels[0], RAG_EMBEDDING_MODEL);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].model, 'gemini-4-hydrogen');
    assert.equal(res.ragStatus, 'grounded');
    assert.equal(res.model, 'gemini-4-hydrogen');
    assert.equal(res.citations.length, 1);
    assert.equal(res.citations[0].chunkId, 'chunk-pothole-1');
  });
});

test('2. Primary 503 UNAVAILABLE falls back once to gemini-3.1-flash-lite with identical config & logs cleanly', async () => {
  await withMockedFirestoreFetch(async () => {
    const infoLogs: any[] = [];
    const warnLogs: any[] = [];
    const origInfo = console.info;
    const origWarn = console.warn;
    console.info = (...args: any[]) => infoLogs.push(args);
    console.warn = (...args: any[]) => warnLogs.push(args);

    try {
      const { mockAi, calls } = makeMockEmbeddingClient(async (req) => {
        if (req.model === RAG_GENERATION_MODEL) {
          throw make503Error();
        }
        assert.equal(req.model, RAG_FALLBACK_GENERATION_MODEL);
        return {
          text: JSON.stringify({
            inScope: true,
            answerStatus: 'grounded',
            answer: 'To report a pothole, capture a photo with GPS coordinates and submit it in UrbanEye AI.',
            citedChunkIds: ['chunk-pothole-1'],
            reason: 'Grounded in chunk-pothole-1',
          }),
        };
      });

      const res = await answerWithStrictRag({
        config: TEST_CONFIG,
        ai: mockAi,
        message: 'How can I report a pothole?',
        language: 'en',
      });

      assert.equal(calls.length, 2);
      assert.equal(calls[0].model, 'gemini-4-hydrogen');
      assert.equal(calls[1].model, 'gemini-3.1-flash-lite');
      // Identical contents, systemInstruction, ThinkingLevel.LOW, JSON schema preserved
      assert.equal(calls[1].contents, calls[0].contents);
      assert.equal(calls[1].config.systemInstruction, calls[0].config.systemInstruction);
      assert.deepEqual(calls[1].config.thinkingConfig, { thinkingLevel: ThinkingLevel.LOW });
      assert.equal(calls[1].config.responseMimeType, 'application/json');
      assert.deepEqual(calls[1].config.responseSchema, calls[0].config.responseSchema);

      assert.equal(res.ragStatus, 'grounded');
      assert.equal(res.model, 'gemini-3.1-flash-lite');
      assert.equal(res.citations.length, 1);
      assert.equal(res.citations[0].chunkId, 'chunk-pothole-1');

      // Secure logging check: logs succeeded model and primary failure category, zero PII/query text
      const logSerialized = JSON.stringify({ infoLogs, warnLogs });
      assert.ok(logSerialized.includes('gemini-3.1-flash-lite'));
      assert.ok(logSerialized.includes('TRANSIENT_MODEL_OVERLOAD_503'));
      assert.equal(logSerialized.includes('How can I report a pothole?'), false);
    } finally {
      console.info = origInfo;
      console.warn = origWarn;
    }
  });
});

test('3. Primary HTTP 429 RESOURCE_EXHAUSTED does NOT fall back or retry', async () => {
  await withMockedFirestoreFetch(async () => {
    const fakeKey = 'AIzaSyTestQuotaSecret1234567890';
    const { mockAi, calls } = makeMockEmbeddingClient(async () => {
      throw make429Error(fakeKey);
    });

    await assert.rejects(
      () =>
        answerWithStrictRag({
          config: TEST_CONFIG,
          ai: mockAi,
          message: 'How can I report a pothole?',
          language: 'en',
        }),
      (err: any) => {
        const c = classifyGeminiError(err, fakeKey);
        assert.equal(c.isQuotaError, true);
        assert.equal(c.isTransientOverload, false);
        assert.equal(c.failureCategory, 'QUOTA_EXHAUSTED');
        return true;
      }
    );

    assert.equal(calls.length, 1, 'Must never invoke fallback on 429 RESOURCE_EXHAUSTED');
    assert.equal(calls[0].model, RAG_GENERATION_MODEL);
  });
});

test('4. Primary authentication/permission failure does NOT fall back', async () => {
  await withMockedFirestoreFetch(async () => {
    const fakeKey = 'AIzaSyInvalidAuthSecret1234567890';
    const { mockAi, calls } = makeMockEmbeddingClient(async () => {
      throw makeAuthError(fakeKey);
    });

    await assert.rejects(
      () =>
        answerWithStrictRag({
          config: TEST_CONFIG,
          ai: mockAi,
          message: 'How can I report a pothole?',
          language: 'en',
        }),
      (err: any) => {
        const c = classifyGeminiError(err, fakeKey);
        assert.equal(c.isQuotaError, false);
        assert.equal(c.isTransientOverload, false);
        assert.equal(c.failureCategory, 'AUTH_OR_PERMISSION_ERROR');
        assert.equal(c.sanitizedTechnicalMessage.includes(fakeKey), false);
        return true;
      }
    );

    assert.equal(calls.length, 1, 'Must never invoke fallback on authentication/permission failure');
  });
});

test('5. Both primary and fallback models returning 503 yield safe localized unavailability without leaking internals', async () => {
  await withMockedFirestoreFetch(async () => {
    for (const lang of ['en', 'hi', 'te'] as const) {
      const { mockAi, calls } = makeMockEmbeddingClient(async () => {
        throw make503Error();
      });

      let caughtErr: any = null;
      try {
        await answerWithStrictRag({
          config: TEST_CONFIG,
          ai: mockAi,
          message: 'How can I report a pothole?',
          language: lang,
        });
      } catch (err) {
        caughtErr = err;
      }

      assert.ok(caughtErr, 'Should throw when both primary and fallback fail');
      assert.equal(calls.length, 2);
      assert.equal(calls[0].model, RAG_GENERATION_MODEL);
      assert.equal(calls[1].model, RAG_FALLBACK_GENERATION_MODEL);

      const { httpResponse } = buildChatAssistantErrorResponse(caughtErr, lang);
      assert.equal(httpResponse.httpStatus, 503);
      assert.equal(httpResponse.body.errorCode, 'AI_ASSISTANT_UNAVAILABLE');
      assert.equal(httpResponse.body.error, FRIENDLY_GENERIC_UNAVAILABLE_MESSAGES[lang]);
      const payloadStr = JSON.stringify(httpResponse.body);
      assert.equal(/experiencing high demand|spikes in demand|gemini-|AIza|\b503\b|RESOURCE_EXHAUSTED|node_modules/i.test(payloadStr), false);
    }
  });
});

test('6. Post-generation grounding rejects invented fallback citations', async () => {
  await withMockedFirestoreFetch(async () => {
    // 6a. All citations invented -> rejected to knowledge_missing with 0 citations
    const caseA = makeMockEmbeddingClient(async (req) => {
      if (req.model === RAG_GENERATION_MODEL) throw make503Error();
      return {
        text: JSON.stringify({
          inScope: true,
          answerStatus: 'grounded',
          answer: 'Claimed answer citing hallucinated ID.',
          citedChunkIds: ['invented-chunk-999'],
          reason: 'Invented citation test',
        }),
      };
    });

    const resA = await answerWithStrictRag({
      config: TEST_CONFIG,
      ai: caseA.mockAi,
      message: 'How can I report a pothole?',
      language: 'en',
    });
    assert.equal(resA.model, RAG_FALLBACK_GENERATION_MODEL);
    assert.equal(resA.ragStatus, 'knowledge_missing');
    assert.deepEqual(resA.citations, []);

    // 6b. Mixed valid + invented citations -> invented ID filtered out, only retrieved chunk kept
    const caseB = makeMockEmbeddingClient(async (req) => {
      if (req.model === RAG_GENERATION_MODEL) throw make503Error();
      return {
        text: JSON.stringify({
          inScope: true,
          answerStatus: 'grounded',
          answer: 'Report potholes using photo and GPS in UrbanEye AI.',
          citedChunkIds: ['invented-999', 'chunk-pothole-1'],
          reason: 'Mixed citation test',
        }),
      };
    });

    const resB = await answerWithStrictRag({
      config: TEST_CONFIG,
      ai: caseB.mockAi,
      message: 'How can I report a pothole?',
      language: 'en',
    });
    assert.equal(resB.ragStatus, 'grounded');
    assert.equal(resB.model, RAG_FALLBACK_GENERATION_MODEL);
    assert.deepEqual(
      resB.citations.map((c) => c.chunkId),
      ['chunk-pothole-1']
    );
  });
});

test('7. Fallback works identically for English, Hindi, and Telugu queries', async () => {
  await withMockedFirestoreFetch(async () => {
    const cases: Array<{ lang: 'en' | 'hi' | 'te'; query: string; expectedReply: string }> = [
      {
        lang: 'en',
        query: 'How can I report a pothole?',
        expectedReply: 'Upload a photo and GPS coordinates in UrbanEye AI.',
      },
      {
        lang: 'hi',
        query: 'मैं सड़क के गड्ढे की शिकायत कैसे दर्ज कर सकता हूँ?',
        expectedReply: 'UrbanEye AI में फ़ोटो और GPS लोकेशन अपलोड करके गड्ढे की शिकायत दर्ज करें।',
      },
      {
        lang: 'te',
        query: 'రోడ్డు గుంత ఫిర్యాదు ఎలా నమోదు చేయాలి?',
        expectedReply: 'UrbanEye AI లో ఫోటో మరియు GPS స్థానాన్ని అప్‌లోడ్ చేసి ఫిర్యాదు చేయండి.',
      },
    ];

    for (const tc of cases) {
      const { mockAi, calls } = makeMockEmbeddingClient(async (req) => {
        if (req.model === RAG_GENERATION_MODEL) throw make503Error();
        return {
          text: JSON.stringify({
            inScope: true,
            answerStatus: 'grounded',
            answer: tc.expectedReply,
            citedChunkIds: ['chunk-pothole-1'],
            reason: `Grounded answer in ${tc.lang}`,
          }),
        };
      });

      const res = await answerWithStrictRag({
        config: TEST_CONFIG,
        ai: mockAi,
        message: tc.query,
        language: tc.lang,
      });

      assert.equal(calls.length, 2);
      assert.equal(res.ragStatus, 'grounded');
      assert.equal(res.model, RAG_FALLBACK_GENERATION_MODEL);
      assert.equal(res.reply, tc.expectedReply);
      assert.equal(res.citations[0].chunkId, 'chunk-pothole-1');
    }
  });
});

test('8. 429 quota response formatting stays localized across EN/HI/TE', () => {
  const err429 = make429Error('AIzaSySecretKey1234567890');
  for (const lang of ['en', 'hi', 'te'] as const) {
    const { httpResponse } = buildChatAssistantErrorResponse(err429, lang, 'AIzaSySecretKey1234567890');
    assert.equal(httpResponse.body.errorCode, 'GEMINI_QUOTA_EXHAUSTED');
    assert.equal(httpResponse.body.error, FRIENDLY_QUOTA_MESSAGES[lang]);
  }
});
