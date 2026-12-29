import React, { useEffect, useRef, useState } from "react";
import {
  SafeAreaView,
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Switch,
  ActivityIndicator,
  Linking,
  Platform,
  StatusBar,
  KeyboardAvoidingView,
  Alert,
} from "react-native";
import { Audio } from "expo-av";
import * as Speech from "expo-speech";
import { evaluate } from "mathjs";

// ----------------------------
// CONFIG
// ----------------------------

const GROQ_API_KEY = process.env.EXPO_PUBLIC_GROQ_API_KEY || "";
const OLLAMA_BASE_URL = process.env.EXPO_PUBLIC_OLLAMA_BASE_URL || "";
const OLLAMA_MODEL = process.env.EXPO_PUBLIC_OLLAMA_MODEL || "llama3.1:8b";

const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
const GROQ_CHAT_MODEL = "llama-3.1-8b-instant";
const GROQ_WHISPER_MODEL = "whisper-large-v3";

const SYSTEM_PROMPT = `
You are Free Voice Agent, a helpful mobile AI assistant.

Rules:
- Be concise.
- Be friendly.
- Answer in a way that is easy to speak out loud.
- Do not output markdown unless asked.
- If you do not know, say you do not know.
`.trim();

function normalizeBaseUrl(url) {
  if (!url) return "";
  return url.endsWith("/v1") ? url : `${url}/v1`;
}

const hasGroq = GROQ_API_KEY.trim().length > 0;
const hasOllama =
  OLLAMA_BASE_URL.trim().length > 0 &&
  !OLLAMA_BASE_URL.includes("YOUR_COMPUTER_IP");

const hasBrain = hasGroq || hasOllama;

// ----------------------------
// AI BRAIN CALL
// ----------------------------

async function callLLM(messages) {
  let baseUrl = "";
  let apiKey = "";
  let model = "";

  if (hasGroq) {
    baseUrl = GROQ_BASE_URL;
    apiKey = GROQ_API_KEY;
    model = GROQ_CHAT_MODEL;
  } else if (hasOllama) {
    baseUrl = normalizeBaseUrl(OLLAMA_BASE_URL);
    apiKey = "ollama";
    model = OLLAMA_MODEL;
  } else {
    throw new Error("No AI brain configured. Add Groq key or Ollama URL.");
  }

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.2,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`AI error ${response.status}: ${errorText}`);
  }

  const data = await response.json();
  return data.choices?.[0]?.message?.content?.trim() || "";
}

// ----------------------------
// VOICE TRANSCRIPTION
// ----------------------------

async function transcribeAudio(uri) {
  if (!hasGroq) {
    throw new Error("Voice input needs EXPO_PUBLIC_GROQ_API_KEY.");
  }

  const formData = new FormData();

  formData.append("model", GROQ_WHISPER_MODEL);
  formData.append("response_format", "text");
  formData.append("file", {
    uri,
    name: "voice.m4a",
    type: "audio/m4a",
  });

  const response = await fetch(
    `${GROQ_BASE_URL}/audio/transcriptions`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${GROQ_API_KEY}`,
      },
      body: formData,
    }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Transcription error ${response.status}: ${errorText}`);
  }

  const text = await response.text();
  return text.trim();
}

// ----------------------------
// SEARCH TOOLS
// ----------------------------

function stripHtml(html = "") {
  return html.replace(/<[^>]*>/g, "");
}

async function searchDuckDuckGo(query) {
  try {
    const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(
      query
    )}&format=json&no_html=1&skip_disambig=1`;

    const response = await fetch(url);
    const data = await response.json();

    if (data.AbstractText) {
      return `${data.Heading || query}\n${data.AbstractText}`;
    }

    if (data.Answer) {
      return String(data.Answer);
    }

    if (data.Definition) {
      return data.Definition;
    }

    return "";
  } catch {
    return "";
  }
}

async function searchWikipedia(query) {
  try {
    const searchUrl =
      "https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=" +
      encodeURIComponent(query) +
      "&format=json&origin=*&srlimit=1";

    const searchResponse = await fetch(searchUrl);
    const searchData = await searchResponse.json();

    const first = searchData?.query?.search?.[0];

    if (!first) {
      return "";
    }

    const title = first.title;

    const summaryUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
      title
    )}`;

    const summaryResponse = await fetch(summaryUrl);
    const summaryData = await summaryResponse.json();

    if (summaryData?.extract) {
      return `${summaryData.title}\n${summaryData.extract}`;
    }

    return `${first.title}\n${stripHtml(first.snippet || "")}`;
  } catch {
    return "";
  }
}

async function webSearch(query) {
  const ddgResult = await searchDuckDuckGo(query);

  if (ddgResult) {
    return ddgResult;
  }

  const wikiResult = await searchWikipedia(query);

  if (wikiResult) {
    return wikiResult;
  }

  return "I could not find search results. Please check your internet connection.";
}

// ----------------------------
// LOCAL COMMAND TOOLS
// ----------------------------

function looksLikeMath(text) {
  const cleaned = text
    .toLowerCase()
    .replace(/calculate|compute|what is|what's|solve|equals?|=|\?/g, "")
    .trim();

  const isMath =
    /^[0-9+\-*/().,%^ ]+$/.test(cleaned) &&
    /[0-9]/.test(cleaned) &&
    /[+\-*/^%]/.test(cleaned);

  return isMath ? cleaned : null;
}

function safeMath(expression) {
  const cleanedExpression = expression.replace(/,/g, "");
  const result = evaluate(cleanedExpression);
  return `${expression} = ${result}`;
}

function getTimeAnswer() {
  const now = new Date();
  const time = now.toLocaleTimeString();
  const date = now.toLocaleDateString();

  return `It is ${time} on ${date}.`;
}

function handleLocalCommand(text) {
  const lower = text.toLowerCase().trim();

  if (
    /what time|current time|what's the time|tell me the time|date today|what day/.test(
      lower
    )
  ) {
    return {
      answer: getTimeAnswer(),
    };
  }

  const mathExpression = looksLikeMath(text);

  if (mathExpression) {
    try {
      return {
        answer: safeMath(mathExpression),
      };
    } catch {
      return null;
    }
  }

  return null;
}

const siteMap = {
  youtube: "https://www.youtube.com",
  google: "https://www.google.com",
  gmail: "https://mail.google.com",
  maps: "https://maps.google.com",
  twitter: "https://twitter.com",
  x: "https://x.com",
  instagram: "https://www.instagram.com",
  facebook: "https://www.facebook.com",
  whatsapp: "https://web.whatsapp.com",
  github: "https://github.com",
  chatgpt: "https://chatgpt.com",
  netflix: "https://www.netflix.com",
  spotify: "https://open.spotify.com",
};

async function handleOpenCommand(text) {
  const lower = text.toLowerCase().trim();

  const urlMatch = text.match(/https?:\/\/[^\s]+/i);

  if (urlMatch) {
    return {
      answer: `Opening ${urlMatch[0]}`,
      url: urlMatch[0],
    };
  }

  for (const [site, url] of Object.entries(siteMap)) {
    const pattern = new RegExp(`\\b${site}\\b`, "i");
    if (pattern.test(lower)) {
      return {
        answer: `Opening ${site}.`,
        url,
      };
    }
  }

  if (/^(open|launch|go to)/.test(lower)) {
    const possible = lower.replace(/^(open|launch|go to)\s+/, "").trim();

    if (possible) {
      const cleaned = possible.replace(/\s+/g, "");

      if (cleaned.includes(".")) {
        return {
          answer: `Opening ${possible}.`,
          url: `https://${cleaned}`,
        };
      }

      return {
        answer:
          "I can open sites like YouTube, Google, Gmail, Maps, X, Instagram, GitHub, Netflix, and Spotify.",
        url: null,
      };
    }
  }

  return null;
}

function shouldSearch(text) {
  const lower = text.toLowerCase();

  return /search|latest|news|weather|price|stock|score|current|today|who is|who was|what is|what are|where is|when is|how old|tell me about|meaning of|definition of/.test(
    lower
  );
}

function getSearchQuery(text) {
  return text.replace(/^(search( for)?|look up|find)\s+/i, "").trim();
}

// ----------------------------
// MAIN APP
// ----------------------------

export default function App() {
  const [messages, setMessages] = useState([
    {
      role: "bot",
      text: "Hello. I am Free Voice Agent. You can type or use the mic button.",
    },
  ]);

  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Starting...");
  const [speakEnabled, setSpeakEnabled] = useState(true);
  const [isRecording, setIsRecording] = useState(false);

  const scrollRef = useRef(null);
  const recordingRef = useRef(null);

  useEffect(() => {
    if (hasGroq) {
      setStatus("Groq cloud brain ready");
    } else if (hasOllama) {
      setStatus("Ollama local brain ready");
    } else {
      setStatus("No AI brain configured. Using local commands and search fallback.");
    }

    return () => {
      Speech.stop();
    };
  }, []);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollToEnd({ animated: true });
    }
  }, [messages]);

  function respond(answer, url = null) {
    setMessages((prev) => [
      ...prev,
      {
        role: "bot",
        text: answer,
      },
    ]);

    if (speakEnabled) {
      Speech.stop();
      Speech.speak(answer, {
        language: "en",
      });
    }

    if (url) {
      Linking.openURL(url).catch(() => {
        Alert.alert("Error", "Could not open that link.");
      });
    }
  }

  async function handleUserMessage(rawText) {
    const text = rawText.trim();

    if (!text || busy) {
      return;
    }

    const previousHistory = messages;

    setInput("");
    setMessages((prev) => [
      ...prev,
      {
        role: "user",
        text,
      },
    ]);

    setBusy(true);
    setStatus("Thinking...");

    try {
      const localResult = handleLocalCommand(text);

      if (localResult) {
        respond(localResult.answer);
        return;
      }

      const openResult = await handleOpenCommand(text);

      if (openResult) {
        respond(openResult.answer, openResult.url);
        return;
      }

      const query = getSearchQuery(text);

      const searchNeeded =
        /^search/i.test(text) || shouldSearch(text) || !hasBrain;

      if (searchNeeded) {
        setStatus("Searching...");

        const searchResult = await webSearch(query);

        if (hasBrain) {
          setStatus("Summarizing...");

          const answer = await callLLM([
            {
              role: "system",
              content:
                "You are a helpful mobile assistant. Answer concisely using the provided search context. If the context is not enough, say so.",
            },
            {
              role: "user",
              content: `User request: ${text}\n\nSearch context:\n${searchResult}`,
            },
          ]);

          respond(answer);
        } else {
          respond(searchResult);
        }

        return;
      }

      setStatus("Asking AI...");

      const historyForLLM = previousHistory.slice(-8).map((message) => ({
        role: message.role === "bot" ? "assistant" : "user",
        content: message.text,
      }));

      const answer = await callLLM([
        {
          role: "system",
          content: SYSTEM_PROMPT,
        },
        ...historyForLLM,
        {
          role: "user",
          content: text,
        },
      ]);

      respond(answer);
    } catch (error) {
      respond(`Sorry, I hit an error: ${error.message}`);
    } finally {
      setBusy(false);
      setStatus("Ready");
    }
  }

  async function startRecording() {
    try {
      const permission = await Audio.requestPermissionsAsync();

      if (permission.status !== "granted") {
        Alert.alert(
          "Microphone permission needed",
          "Please allow microphone access to use voice commands."
        );
        return;
      }

      await Audio.setAudioModeAsync({
        allowsRecordingIOS: true,
        playsInSilentModeIOS: true,
        staysActiveInBackground: false,
        shouldPlay: false,
      });

      const { recording } = await Audio.Recording.createAsync(
        Audio.RecordingOptionsPresets.HIGH_QUALITY
      );

      recordingRef.current = recording;
      setIsRecording(true);
      setStatus("Recording... Tap mic to stop.");
    } catch (error) {
      setStatus("Voice error");
      setMessages((prev) => [
        ...prev,
        {
          role: "bot",
          text: `Voice error: ${error.message}`,
        },
      ]);
    }
  }

  async function stopRecording() {
    if (!recordingRef.current) {
      return;
    }

    try {
      await recordingRef.current.stopAndUnloadAsync();

      const uri = recordingRef.current.getURI();

      recordingRef.current = null;
      setIsRecording(false);

      if (Platform.OS === "ios") {
        await Audio.setAudioModeAsync({
          allowsRecordingIOS: false,
        });
      }

      if (!uri) {
        setStatus("Could not hear anything.");
        return;
      }

      setStatus("Transcribing...");

      const transcript = await transcribeAudio(uri);

      if (transcript) {
        await handleUserMessage(transcript);
      } else {
        setStatus("Could not hear anything.");
      }
    } catch (error) {
      recordingRef.current = null;
      setIsRecording(false);
      setStatus("Voice error");
      setMessages((prev) => [
        ...prev,
        {
          role: "bot",
          text: `Voice error: ${error.message}`,
        },
      ]);
    }
  }

  async function toggleRecording() {
    if (busy) {
      return;
    }

    if (!hasGroq) {
      setMessages((prev) => [
        ...prev,
        {
          role: "bot",
          text: "Voice input needs a Groq API key. Set EXPO_PUBLIC_GROQ_API_KEY in your .env file, or type your command instead.",
        },
      ]);
      return;
    }

    if (isRecording) {
      await stopRecording();
    } else {
      await startRecording();
    }
  }

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" />

      <View style={styles.header}>
        <Text style={styles.title}>Free Voice Agent</Text>

        <View style={styles.voiceToggleRow}>
          <Text style={styles.voiceToggleLabel}>Speak replies</Text>
          <Switch
            value={speakEnabled}
            onValueChange={setSpeakEnabled}
            trackColor={{ true: "#2563eb", false: "#334155" }}
          />
        </View>
      </View>

      <Text style={styles.status}>{status}</Text>

      <ScrollView
        ref={scrollRef}
        style={styles.chat}
        contentContainerStyle={styles.chatContent}
      >
        {messages.map((message, index) => (
          <View
            key={index}
            style={[
              styles.message,
              message.role === "user" ? styles.userMessage : styles.botMessage,
            ]}
          >
            <Text style={styles.messageText}>{message.text}</Text>
          </View>
        ))}

        {busy && <ActivityIndicator color="#38bdf8" style={styles.loader} />}
      </ScrollView>

      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <View style={styles.inputRow}>
          <TextInput
            style={styles.input}
            value={input}
            onChangeText={setInput}
            placeholder="Type a command..."
            placeholderTextColor="#94a3b8"
            onSubmitEditing={() => handleUserMessage(input)}
            returnKeyType="send"
          />

          <TouchableOpacity
            style={styles.sendButton}
            onPress={() => handleUserMessage(input)}
            disabled={busy || !input.trim()}
          >
            <Text style={styles.buttonText}>Send</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.micButton,
              isRecording ? styles.micActive : null,
              busy ? styles.disabledButton : null,
            ]}
            onPress={toggleRecording}
            disabled={busy}
          >
            <Text style={styles.buttonText}>
              {isRecording ? "Stop" : "Mic"}
            </Text>
          </TouchableOpacity>
        </View>

        <Text style={styles.hint}>
          Try: "What time is it?", "Calculate 25 * 8", "Open YouTube", "Search latest AI news"
        </Text>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

// ----------------------------
// STYLES
// ----------------------------

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#0b0f19",
  },

  header: {
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 8,
  },

  title: {
    color: "#ffffff",
    fontSize: 24,
    fontWeight: "700",
    textAlign: "center",
  },

  voiceToggleRow: {
    marginTop: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },

  voiceToggleLabel: {
    color: "#cbd5e1",
    fontSize: 14,
  },

  status: {
    color: "#38bdf8",
    textAlign: "center",
    marginBottom: 8,
    minHeight: 18,
    fontSize: 13,
  },

  chat: {
    flex: 1,
    paddingHorizontal: 12,
  },

  chatContent: {
    paddingBottom: 16,
  },

  message: {
    maxWidth: "85%",
    padding: 12,
    borderRadius: 14,
    marginBottom: 10,
  },

  userMessage: {
    backgroundColor: "#2563eb",
    alignSelf: "flex-end",
  },

  botMessage: {
    backgroundColor: "#111827",
    borderWidth: 1,
    borderColor: "#1f2937",
    alignSelf: "flex-start",
  },

  messageText: {
    color: "#ffffff",
    fontSize: 15,
    lineHeight: 21,
  },

  loader: {
    marginVertical: 10,
  },

  inputRow: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: "#111827",
    backgroundColor: "#020617",
  },

  input: {
    flex: 1,
    backgroundColor: "#0f172a",
    color: "#ffffff",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#1e293b",
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },

  sendButton: {
    backgroundColor: "#2563eb",
    borderRadius: 12,
    paddingHorizontal: 14,
    justifyContent: "center",
  },

  micButton: {
    backgroundColor: "#16a34a",
    borderRadius: 12,
    paddingHorizontal: 14,
    justifyContent: "center",
  },

  micActive: {
    backgroundColor: "#dc2626",
  },

  disabledButton: {
    opacity: 0.5,
  },

  buttonText: {
    color: "#ffffff",
    fontWeight: "600",
  },

  hint: {
    color: "#64748b",
    textAlign: "center",
    paddingBottom: 10,
    paddingHorizontal: 16,
    fontSize: 12,
  },
});
