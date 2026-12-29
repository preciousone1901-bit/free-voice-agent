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
  Modal,
} from "react-native";
import {
  useAudioRecorder,
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
} from "expo-audio";
import * as Speech from "expo-speech";
import * as SecureStore from "expo-secure-store";
import { evaluate } from "mathjs";

// ----------------------------
// CONFIG & SECURE STORAGE KEYS
// ----------------------------

const ENV_GROQ_API_KEY = process.env.EXPO_PUBLIC_GROQ_API_KEY || "";
const ENV_OLLAMA_BASE_URL = process.env.EXPO_PUBLIC_OLLAMA_BASE_URL || "";
const ENV_OLLAMA_MODEL = process.env.EXPO_PUBLIC_OLLAMA_MODEL || "llama3.1:8b";

const STORAGE_GROQ_KEY = "free_voice_agent_groq_key";
const STORAGE_OLLAMA_URL = "free_voice_agent_ollama_url";
const STORAGE_OLLAMA_MODEL = "free_voice_agent_ollama_model";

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
  const trimmed = url.trim().replace(/\/+$/, "");
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

function getConfigFlags(groqKey, ollamaUrl) {
  const hasGroq = groqKey.trim().length > 0;
  const hasOllama =
    ollamaUrl.trim().length > 0 && !ollamaUrl.includes("YOUR_COMPUTER_IP");
  return {
    hasGroq,
    hasOllama,
    hasBrain: hasGroq || hasOllama,
  };
}

function getStatusLabel(groqKey, ollamaUrl) {
  const { hasGroq, hasOllama } = getConfigFlags(groqKey, ollamaUrl);
  if (hasGroq) {
    return "Groq cloud brain & voice ready";
  }
  if (hasOllama) {
    return "Ollama local brain ready (voice needs Groq key)";
  }
  return "No AI key set — tap Settings to enable AI & voice";
}

// ----------------------------
// AI BRAIN CALL
// ----------------------------

async function callLLM(messages, config) {
  const { hasGroq, hasOllama } = getConfigFlags(
    config.groqKey,
    config.ollamaUrl
  );

  let baseUrl = "";
  let apiKey = "";
  let model = "";

  if (hasGroq) {
    baseUrl = GROQ_BASE_URL;
    apiKey = config.groqKey.trim();
    model = GROQ_CHAT_MODEL;
  } else if (hasOllama) {
    baseUrl = normalizeBaseUrl(config.ollamaUrl);
    apiKey = "ollama";
    model = (config.ollamaModel || "llama3.1:8b").trim();
  } else {
    throw new Error("No AI brain configured. Tap Settings to add a Groq key or Ollama URL.");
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

async function transcribeAudio(uri, groqKey) {
  const trimmedKey = (groqKey || "").trim();
  if (!trimmedKey) {
    throw new Error("Voice input needs a Groq API key. Tap Settings to add yours.");
  }

  const formData = new FormData();

  formData.append("model", GROQ_WHISPER_MODEL);
  formData.append("response_format", "text");
  formData.append("file", {
    uri,
    name: "voice.m4a",
    type: "audio/m4a",
  });

  const response = await fetch(`${GROQ_BASE_URL}/audio/transcriptions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${trimmedKey}`,
    },
    body: formData,
  });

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
}

async function searchWikipedia(query) {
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
}

async function webSearch(query) {
  let networkError = false;

  try {
    const ddgResult = await searchDuckDuckGo(query);
    if (ddgResult) {
      return ddgResult;
    }
  } catch {
    networkError = true;
  }

  try {
    const wikiResult = await searchWikipedia(query);
    if (wikiResult) {
      return wikiResult;
    }
  } catch {
    networkError = true;
  }

  if (networkError) {
    return "Could not reach search services. Please check your internet connection.";
  }

  return `I could not find search results for "${query}". Try a different question, or tap Settings to add a Groq API key for AI chat.`;
}

// ----------------------------
// LOCAL COMMAND TOOLS
// ----------------------------

function looksLikeApiKey(text) {
  return /gsk_[A-Za-z0-9]{15,}/.test(text);
}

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
      text: "Hello. I am Free Voice Agent. Tap Settings to add a Groq API key for AI chat and voice input, or try commands like \"What time is it?\", \"Calculate 25 * 8\", or \"Open YouTube\".",
    },
  ]);

  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Starting...");
  const [speakEnabled, setSpeakEnabled] = useState(true);
  const [isRecording, setIsRecording] = useState(false);

  // Runtime AI configuration (loaded from SecureStore or .env defaults)
  const [groqKey, setGroqKey] = useState(ENV_GROQ_API_KEY);
  const [ollamaUrl, setOllamaUrl] = useState(ENV_OLLAMA_BASE_URL);
  const [ollamaModel, setOllamaModel] = useState(ENV_OLLAMA_MODEL);

  // Settings modal state
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draftGroqKey, setDraftGroqKey] = useState(ENV_GROQ_API_KEY);
  const [draftOllamaUrl, setDraftOllamaUrl] = useState(ENV_OLLAMA_BASE_URL);
  const [draftOllamaModel, setDraftOllamaModel] = useState(ENV_OLLAMA_MODEL);

  const scrollRef = useRef(null);
  const audioRecorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);

  useEffect(() => {
    let mounted = true;

    async function loadSavedSettings() {
      try {
        const [savedGroq, savedOllamaUrl, savedOllamaModel] = await Promise.all([
          SecureStore.getItemAsync(STORAGE_GROQ_KEY),
          SecureStore.getItemAsync(STORAGE_OLLAMA_URL),
          SecureStore.getItemAsync(STORAGE_OLLAMA_MODEL),
        ]);

        if (!mounted) return;

        const nextGroq = savedGroq !== null ? savedGroq : ENV_GROQ_API_KEY;
        const nextUrl =
          savedOllamaUrl !== null ? savedOllamaUrl : ENV_OLLAMA_BASE_URL;
        const nextModel =
          savedOllamaModel !== null ? savedOllamaModel : ENV_OLLAMA_MODEL;

        setGroqKey(nextGroq);
        setOllamaUrl(nextUrl);
        setOllamaModel(nextModel);

        setDraftGroqKey(nextGroq);
        setDraftOllamaUrl(nextUrl);
        setDraftOllamaModel(nextModel);

        setStatus(getStatusLabel(nextGroq, nextUrl));
      } catch {
        if (!mounted) return;
        setStatus(getStatusLabel(ENV_GROQ_API_KEY, ENV_OLLAMA_BASE_URL));
      }
    }

    loadSavedSettings();

    return () => {
      mounted = false;
      Speech.stop();
    };
  }, []);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollToEnd({ animated: true });
    }
  }, [messages]);

  function openSettings() {
    setDraftGroqKey(groqKey);
    setDraftOllamaUrl(ollamaUrl);
    setDraftOllamaModel(ollamaModel);
    setSettingsOpen(true);
  }

  async function saveSettings() {
    const cleanGroq = draftGroqKey.trim();
    const cleanUrl = draftOllamaUrl.trim();
    const cleanModel = draftOllamaModel.trim() || "llama3.1:8b";

    try {
      await Promise.all([
        cleanGroq
          ? SecureStore.setItemAsync(STORAGE_GROQ_KEY, cleanGroq)
          : SecureStore.deleteItemAsync(STORAGE_GROQ_KEY),
        cleanUrl
          ? SecureStore.setItemAsync(STORAGE_OLLAMA_URL, cleanUrl)
          : SecureStore.deleteItemAsync(STORAGE_OLLAMA_URL),
        SecureStore.setItemAsync(STORAGE_OLLAMA_MODEL, cleanModel),
      ]);

      setGroqKey(cleanGroq);
      setOllamaUrl(cleanUrl);
      setOllamaModel(cleanModel);
      setSettingsOpen(false);
      setStatus(getStatusLabel(cleanGroq, cleanUrl));

      respond(
        cleanGroq
          ? "Groq API key saved securely on this device. AI chat and voice input are now enabled."
          : getStatusLabel(cleanGroq, cleanUrl)
      );
    } catch (error) {
      Alert.alert("Could not save settings", error.message);
    }
  }

  async function clearGroqKey() {
    try {
      await SecureStore.deleteItemAsync(STORAGE_GROQ_KEY);
      setDraftGroqKey("");
      setGroqKey("");
      setStatus(getStatusLabel("", ollamaUrl));
    } catch (error) {
      Alert.alert("Error", error.message);
    }
  }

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

    // Never send a pasted Groq API key to chat or web search.
    if (looksLikeApiKey(text)) {
      setInput("");
      respond(
        "For your security, do not paste API keys into the chat box. Tap the Settings button at the top right to save your Groq API key securely on this device."
      );
      return;
    }

    const previousHistory = messages;
    const { hasBrain } = getConfigFlags(groqKey, ollamaUrl);
    const activeConfig = { groqKey, ollamaUrl, ollamaModel };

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

          const answer = await callLLM(
            [
              {
                role: "system",
                content:
                  "You are a helpful mobile assistant. Answer concisely using the provided search context. If the context is not enough, say so.",
              },
              {
                role: "user",
                content: `User request: ${text}\n\nSearch context:\n${searchResult}`,
              },
            ],
            activeConfig
          );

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

      const answer = await callLLM(
        [
          {
            role: "system",
            content: SYSTEM_PROMPT,
          },
          ...historyForLLM,
          {
            role: "user",
            content: text,
          },
        ],
        activeConfig
      );

      respond(answer);
    } catch (error) {
      respond(`Sorry, I hit an error: ${error.message}`);
    } finally {
      setBusy(false);
      setStatus(getStatusLabel(groqKey, ollamaUrl));
    }
  }

  async function startRecording() {
    try {
      const permission = await requestRecordingPermissionsAsync();

      if (!permission.granted) {
        Alert.alert(
          "Microphone permission needed",
          "Please allow microphone access to use voice commands."
        );
        return;
      }

      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
      });

      await audioRecorder.prepareToRecordAsync();
      audioRecorder.record();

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
    if (!isRecording) {
      return;
    }

    try {
      await audioRecorder.stop();

      const uri = audioRecorder.uri;

      setIsRecording(false);

      if (Platform.OS === "ios") {
        await setAudioModeAsync({
          allowsRecording: false,
        });
      }

      if (!uri) {
        setStatus("Could not hear anything.");
        return;
      }

      setStatus("Transcribing...");

      const transcript = await transcribeAudio(uri, groqKey);

      if (transcript) {
        await handleUserMessage(transcript);
      } else {
        setStatus("Could not hear anything.");
      }
    } catch (error) {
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

    const { hasGroq } = getConfigFlags(groqKey, ollamaUrl);

    if (!hasGroq) {
      setMessages((prev) => [
        ...prev,
        {
          role: "bot",
          text: "Voice input needs a Groq API key. Tap the Settings button at the top right to paste your key securely.",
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
      <StatusBar barStyle="light-content" backgroundColor="#0b0f19" />

      <View style={styles.header}>
        <View style={styles.headerTopRow}>
          <View style={styles.headerSpacer} />
          <Text style={styles.title}>Free Voice Agent</Text>
          <TouchableOpacity
            style={styles.settingsButton}
            onPress={openSettings}
          >
            <Text style={styles.settingsButtonText}>Settings</Text>
          </TouchableOpacity>
        </View>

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

      <Modal
        visible={settingsOpen}
        animationType="slide"
        transparent
        onRequestClose={() => setSettingsOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>API Settings</Text>
            <Text style={styles.modalSubtitle}>
              Keys are stored securely on this device only.
            </Text>

            <Text style={styles.fieldLabel}>
              Groq API Key (AI chat + voice input)
            </Text>
            <TextInput
              style={styles.modalInput}
              value={draftGroqKey}
              onChangeText={setDraftGroqKey}
              placeholder="gsk_..."
              placeholderTextColor="#64748b"
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
            />

            <Text style={styles.fieldLabel}>
              Ollama Base URL (optional local AI)
            </Text>
            <TextInput
              style={styles.modalInput}
              value={draftOllamaUrl}
              onChangeText={setDraftOllamaUrl}
              placeholder="http://192.168.1.20:11434/v1"
              placeholderTextColor="#64748b"
              autoCapitalize="none"
              autoCorrect={false}
            />

            <Text style={styles.fieldLabel}>Ollama Model</Text>
            <TextInput
              style={styles.modalInput}
              value={draftOllamaModel}
              onChangeText={setDraftOllamaModel}
              placeholder="llama3.1:8b"
              placeholderTextColor="#64748b"
              autoCapitalize="none"
              autoCorrect={false}
            />

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.clearButton}
                onPress={clearGroqKey}
              >
                <Text style={styles.buttonText}>Clear Key</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.cancelButton}
                onPress={() => setSettingsOpen(false)}
              >
                <Text style={styles.buttonText}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.saveButton}
                onPress={saveSettings}
              >
                <Text style={styles.buttonText}>Save</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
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
    paddingTop: Platform.OS === "android" ? (StatusBar.currentHeight || 28) : 0,
  },

  header: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 8,
  },

  headerTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },

  headerSpacer: {
    width: 72,
  },

  title: {
    color: "#ffffff",
    fontSize: 22,
    fontWeight: "700",
    textAlign: "center",
  },

  settingsButton: {
    backgroundColor: "#1e293b",
    borderWidth: 1,
    borderColor: "#334155",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    width: 72,
    alignItems: "center",
  },

  settingsButtonText: {
    color: "#e2e8f0",
    fontSize: 12,
    fontWeight: "600",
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
    paddingHorizontal: 12,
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
    paddingBottom: Platform.OS === "android" ? 22 : 10,
    paddingHorizontal: 16,
    fontSize: 12,
    backgroundColor: "#020617",
  },

  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.72)",
    justifyContent: "center",
    padding: 20,
  },

  modalCard: {
    backgroundColor: "#0f172a",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#1e293b",
    padding: 18,
  },

  modalTitle: {
    color: "#ffffff",
    fontSize: 20,
    fontWeight: "700",
  },

  modalSubtitle: {
    color: "#94a3b8",
    fontSize: 13,
    marginTop: 4,
    marginBottom: 14,
  },

  fieldLabel: {
    color: "#cbd5e1",
    fontSize: 13,
    fontWeight: "600",
    marginBottom: 6,
    marginTop: 8,
  },

  modalInput: {
    backgroundColor: "#020617",
    color: "#ffffff",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#334155",
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },

  modalActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 8,
    marginTop: 18,
  },

  clearButton: {
    backgroundColor: "#b91c1c",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginRight: "auto",
  },

  cancelButton: {
    backgroundColor: "#334155",
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },

  saveButton: {
    backgroundColor: "#2563eb",
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
});
