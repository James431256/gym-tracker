import React, { useState, useEffect, useCallback, useRef, createContext, useContext } from "react";
import {
  Dumbbell,
  CalendarDays,
  ChartColumn,
  History,
  ClipboardList,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Users,
  Plus,
  Trash2,
  Pencil,
  X,
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  ArrowRight,
  Check,
  Cloud,
  CloudOff,
  RefreshCw,
  ListOrdered,
  Upload,
  MapPin,
  Pin,
  SlidersHorizontal,
  Timer,
} from "lucide-react";
import "./App.css";
import RestTimer, { REST_OPTIONS, formatClock } from "./RestTimer";
import {
  MUSCLES,
  MUSCLE_TYPE_PREFIX,
  getMuscle,
  muscleFromType,
  musclesFor,
  exercisesForMuscle,
  assignMuscle,
} from "./muscles";
import { useCloudSync } from "./sync";
import { useFriends } from "./friends";
import { FriendsScreen, FriendsCalendar } from "./FriendsScreens";
import ProgressChart from "./ProgressChart";
import PlanListSheet from "./PlanListSheet";
import { planToText } from "./planList";
import { ColourPicker, nextFreeColour, toneOfColour } from "./plates";

const loadSaved = (key, fallback) => {
  try {
    const saved = localStorage.getItem(key);
    return saved ? JSON.parse(saved) : fallback;
  } catch {
    return fallback;
  }
};

// Target rep range for double progression: build reps up to the top, then add weight
const REP_MIN = 8;
const REP_MAX = 10;

// Each day is a bumper plate colour (see DESIGN.md)
const DAYS = [
  { id: "back", name: "Back", desc: "Lats, upper back, rear delts", tone: "back" },
  { id: "chest_shoulders", name: "Chest & Shoulders", desc: "Presses, delts", tone: "chest" },
  { id: "arms", name: "Arms", desc: "Biceps, triceps", tone: "arms" },
];

// Days from earlier splits, so old sessions keep their name and plate
const OLD_DAYS = [
  { id: "chest", name: "Chest", tone: "chest" },
  { id: "shoulders_arms", name: "Shoulders & Arms", tone: "arms" },
];

const DEFAULT_EXERCISES = {
  back: [
    "Lat Pulldowns",
    "T-Bar Row",
    "Row",
    "Assisted Pull Ups",
    "Pec Rear Delts",
  ],
  chest_shoulders: [
    "Smith Machine",
    "Chest Press Machine",
    "Cable Chest Exercise",
    "Chest Press (Hands Touch)",
    "Shoulder Press",
    "Lat Raises",
    "Seatbelts",
    "Flys",
  ],
  arms: [
    "Bicep Curls",
    "Preacher Curls",
    "Barbell Skull Crushers",
    "Tricep Extensions",
  ],
};

const ADD_PLACEHOLDERS = {
  back: "Face Pulls",
  chest_shoulders: "Incline Dumbbell Press",
  arms: "Hammer Curls",
};

// Move exercise lists saved under the old push/pull split onto the
// Back / Chest / Shoulders & Arms days; tidyPrefs takes them from there
const migrateExercises = (saved) => {
  if (!saved) return DEFAULT_EXERCISES;
  if (!saved.push && !saved.pull) return saved;
  const result = { back: [], chest: [], shoulders_arms: [] };
  const old = [
    ...(saved.pull || []).map((name) => [name, "back"]),
    ...(saved.push || []).map((name) => [name, "chest"]),
  ];
  old.forEach(([name, fallback]) => {
    const muscle = musclesFor(name)[0];
    const day =
      muscle === "back" || muscle === "chest"
        ? muscle
        : ["shoulders", "biceps", "triceps"].includes(muscle)
        ? "shoulders_arms"
        : fallback;
    if (!result[day].includes(name)) result[day].push(name);
  });
  return result;
};

const completedSets = (sets) =>
  (sets || []).filter((s) => (s.reps || 0) > 0);

const roundWeight = (w) => Math.max(0, Math.round(w * 100) / 100);

// Double progression on an 8-10 rep range:
// - every set at the same weight hit 10+ reps -> add the smallest weight jump
// - every set within 8-10 -> same weight, chase 10 on every set
// - first set in range but a later set fell short -> same weight, rest longer
// - first set short of 8 -> same weight, unless it's well short or the second
//   session in a row below 8, then drop the weight
// - sets at different weights -> every set at the heaviest weight that got 8+
//   reps on each of its sets
export const recommend = (exerciseName, history, jump) => {
  const sets = completedSets(history[0]?.sets);
  if (!sets.length) return null;
  const weight = sets[0].weight || 0;
  const sameWeight = sets.every((s) => (s.weight || 0) === weight);
  const minReps = Math.min(...sets.map((s) => s.reps));
  // On assisted machines less assistance is harder
  const assisted = /assist/i.test(exerciseName);
  const harder = roundWeight(assisted ? weight - jump : weight + jump);
  const easier = roundWeight(assisted ? weight + jump : weight - jump);

  if (sameWeight && minReps >= REP_MAX)
    return {
      action: "up",
      weight: harder,
      assisted,
      reason: `Hit ${REP_MAX}+ reps on every set`,
    };

  if (!sameWeight) {
    const isHarder = (a, b) => (assisted ? a < b : a > b);
    const working = [...new Set(sets.map((s) => s.weight || 0))]
      .sort((a, b) => (isHarder(a, b) ? -1 : 1))
      .find((w) => sets.every((s) => (s.weight || 0) !== w || s.reps >= REP_MIN));
    if (working !== undefined) {
      const reps = Math.min(...sets.filter((s) => (s.weight || 0) === working).map((s) => s.reps));
      if (isHarder(working, weight))
        return {
          action: "up",
          weight: working,
          assisted,
          reason: `${reps} reps at ${working} kg, so do every set there`,
        };
      if (isHarder(weight, working))
        return {
          action: "down",
          weight: working,
          assisted,
          reason: `${weight} kg was too heavy, do every set at ${working} kg`,
        };
      return { action: "stay", weight: working, reason: `Do every set at ${working} kg` };
    }
  }

  if (minReps < REP_MIN) {
    // First set in range but a later one fell away: that's rest, not the weight
    if (sets.length > 1 && sets[0].reps >= REP_MIN)
      return {
        action: "stay",
        weight,
        reason: "Rest 2–3 min so later sets hold up",
      };
    const prev = completedSets(history[1]?.sets);
    const shortTwiceInARow =
      prev.length &&
      (prev[0].weight || 0) === weight &&
      Math.min(...prev.map((s) => s.reps)) < REP_MIN;
    if (minReps <= REP_MIN - 3 || shortTwiceInARow)
      return {
        action: "down",
        weight: easier,
        assisted,
        reason: shortTwiceInARow
          ? `Under ${REP_MIN} reps two sessions running`
          : `Only ${minReps} reps, too heavy for now`,
      };
    return {
      action: "stay",
      weight,
      reason: `Get every set to ${REP_MIN}+ reps`,
    };
  }

  return {
    action: "stay",
    weight,
    reason: sameWeight
      ? `Aim for ${REP_MAX} reps on every set`
      : `Get every set to ${REP_MAX} at ${weight} kg`,
  };
};

const REC_STYLE = {
  up: { Icon: ArrowUp, label: (r) => (r.assisted ? "Less assistance:" : "Go up to") },
  stay: { Icon: ArrowRight, label: () => "Stay at" },
  down: { Icon: ArrowDown, label: (r) => (r.assisted ? "More assistance:" : "Drop to") },
};

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const TABS = [
  ["home", "Train", Dumbbell],
  ["calendar", "Calendar", CalendarDays],
  ["insights", "Stats", ChartColumn],
  ["history", "History", History],
  ["manage", "Plans", ClipboardList],
];

// Workouts logged before gyms existed belong to the first gym
const FIRST_GYM = "gym_main";

const DEFAULT_SETTINGS = {
  defaultSets: 2,
  weightJump: 2.5,
  gyms: [{ id: FIRST_GYM, name: "My gym" }],
  defaultGymId: FIRST_GYM,
  // Per-plan sets and starting weights from plan lists: { planId: { exercise: { sets, weight } } }
  planTargets: {},
  // Each exercise's own defaults wherever it's done: { exercise: { sets, weight, jump } }
  exerciseDefaults: {},
  // What suggestions compare with: "sets" = the last session with the same number of
  // sets, "last" = the last session whatever the sets
  compareBy: "sets",
  // Count down between sets once a set is logged; off until turned on
  restTimer: false,
  restSeconds: 90,
};

// Weight jumps offered for one exercise; any other number can be typed in
const JUMP_OPTIONS = [0.5, 1, 1.25, 2, 2.5, 5];

// "3 sets · starts at 20 kg · +1 kg"
const describeDefaults = (d = {}) =>
  [
    d.sets && `${d.sets} sets`,
    d.weight != null && `starts at ${d.weight} kg`,
    d.jump && `+${d.jump} kg jumps`,
  ]
    .filter(Boolean)
    .join(" · ");

const gymOf = (w) => w.gymId || FIRST_GYM;

// Exercises that sat on the wrong day before body parts were sorted out
const REGROUP = { Flys: "chest_shoulders", "Pec Rear Delts": "back" };

// Chest and Shoulders & Arms days become Chest & Shoulders and Arms:
// shoulder exercises follow chest, biceps and triceps go to arms
const splitArmsDay = (exercises, added) => {
  const { chest = [], shoulders_arms = [], ...rest } = exercises;
  const chestShoulders = [...chest];
  const arms = [];
  shoulders_arms.forEach((name) => {
    const muscle = musclesFor(name, added)[0];
    (muscle === "biceps" || muscle === "triceps" ? arms : chestShoulders).push(name);
  });
  return { ...rest, chest_shoulders: chestShoulders, arms };
};

// Fill in gyms and days, and move regrouped exercises once, so later moves stick
const tidyPrefs = (exercises, settings, added = {}) => {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  if (!s.gyms?.length) s.gyms = DEFAULT_SETTINGS.gyms;
  if (!s.gyms.some((g) => g.id === s.defaultGymId)) s.defaultGymId = s.gyms[0].id;
  const ex =
    !exercises.chest_shoulders && (exercises.chest || exercises.shoulders_arms)
      ? splitArmsDay(exercises, added)
      : { ...exercises };
  Object.keys(DEFAULT_EXERCISES).forEach((d) => {
    if (!ex[d]) ex[d] = DEFAULT_EXERCISES[d];
  });
  if (s.regrouped) return { exercises: ex, settings: s };
  Object.entries(REGROUP).forEach(([name, day]) => {
    const from = Object.keys(ex).find((d) => d !== day && (ex[d] || []).includes(name));
    if (!from) return;
    ex[from] = ex[from].filter((n) => n !== name);
    if (!(ex[day] || []).includes(name)) ex[day] = [...(ex[day] || []), name];
  });
  return { exercises: ex, settings: { ...s, regrouped: true } };
};

// Muscle workouts take their muscle's plate; custom plans and old push/pull
// sessions share the white plate
const toneFor = (type) =>
  [...DAYS, ...OLD_DAYS].find((d) => d.id === type)?.tone ||
  muscleFromType(type)?.tone ||
  "other";

const plural = (n, word) => `${n} ${n === 1 ? word : `${word}s`}`;

const startOfDay = (d) => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
};

const relativeDay = (iso) => {
  const days = Math.round((startOfDay(new Date()) - startOfDay(iso)) / 864e5);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) return `${days} days ago`;
  return new Date(iso).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });
};

// A set counts once it has reps; weight decides first, then reps
const compareSet = (set, last) => {
  if (!set.reps) return "todo";
  if (!last) return "new";
  const w = set.weight || 0,
    lw = last.weight || 0,
    r = set.reps || 0,
    lr = last.reps || 0;
  if (w !== lw) return w > lw ? "up" : "down";
  if (r !== lr) return r > lr ? "up" : "down";
  return "same";
};

// "20×10, 20×9"
const formatSets = (sets) => sets.map((s) => `${s.weight}×${s.reps}`).join(", ");

const STATE_LABEL = {
  todo: "Not logged yet",
  new: "Logged, no previous set",
  up: "Up on last time",
  same: "Same as last time",
  down: "Below last time",
};

// Plans can have their own plate colour, so the app passes down how to look one up
const ToneContext = createContext(toneFor);

// A bumper plate seen face-on, coloured by day or plan
function Disc({ type, tone, size = 32 }) {
  const toneOf = useContext(ToneContext);
  return (
    <svg
      className={`disc tone-${tone || toneOf(type)}`}
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
    >
      <circle cx="16" cy="16" r="15.5" className="disc-face" />
      <circle cx="16" cy="16" r="11" className="disc-ring" />
      <circle cx="16" cy="16" r="3.6" className="disc-hub" />
    </svg>
  );
}

function Sheet({ title, onClose, children, footer }) {
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={20} />
          </button>
        </div>
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-foot">{footer}</div>}
      </div>
    </div>
  );
}

function ConfirmSheet({ title, body, confirmLabel, cancelLabel, onConfirm, onClose, safe }) {
  return (
    <Sheet
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-secondary" onClick={onClose}>
            {cancelLabel || "Cancel"}
          </button>
          <button className={`btn ${safe ? "btn-primary" : "btn-danger"}`} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </>
      }
    >
      <p className="hint">{body}</p>
    </Sheet>
  );
}

function Segmented({ label, options, value, onChange }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o} type="button" aria-pressed={value === o} onClick={() => onChange(o)}>
          {o}
        </button>
      ))}
    </div>
  );
}

export default function GymTracker() {
  // Read saved data during the first render so nothing can overwrite it before it loads
  const [activeWorkout, setActiveWorkout] = useState(() =>
    loadSaved("activeWorkout", null)
  );
  const [screen, setScreen] = useState(() =>
    loadSaved("activeWorkout", null) ? "workout" : "home"
  );
  const [workouts, setWorkouts] = useState(() => loadSaved("gymWorkouts", []));
  const [addDrafts, setAddDrafts] = useState({});
  const [exerciseToDelete, setExerciseToDelete] = useState(null);
  const [workoutToDelete, setWorkoutToDelete] = useState(null);
  const [planToDelete, setPlanToDelete] = useState(null);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [emptySetCount, setEmptySetCount] = useState(0);
  const [confirmDefault, setConfirmDefault] = useState(false);
  // Plan list editor: { planId } to edit one, { planId: null } for a new plan
  const [listEditor, setListEditor] = useState(null);
  // { name, sets, weight, jump } while one exercise's defaults are being edited
  const [defaultsEditor, setDefaultsEditor] = useState(null);
  // { type, sets, jump } while a whole workout's defaults are being edited
  const [planEditor, setPlanEditor] = useState(null);
  // "Removed X · Undo" bar shown for a few seconds after removing something
  const [toast, setToast] = useState(null);
  // Finish moves from the top bar to the bottom once you scroll down to it
  const [atBottom, setAtBottom] = useState(false);
  const bottomRef = useRef(null);
  const [editing, setEditing] = useState(null);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [selectedDate, setSelectedDate] = useState("");
  const [selectedTime, setSelectedTime] = useState("");
  const [pendingWorkoutType, setPendingWorkoutType] = useState(null);
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [customName, setCustomName] = useState("");
  const [customExercises, setCustomExercises] = useState([]);
  const [customExerciseInput, setCustomExerciseInput] = useState("");
  const [customError, setCustomError] = useState("");
  const [editingCustom, setEditingCustom] = useState(null);
  const [addExerciseAt, setAddExerciseAt] = useState(null);
  const [addExerciseSearch, setAddExerciseSearch] = useState("");
  const [showAddExerciseModal, setShowAddExerciseModal] = useState(false);
  const [monthOffset, setMonthOffset] = useState(0);
  const [calendarView, setCalendarView] = useState("Me");
  const [customPlans, setCustomPlans] = useState(() =>
    loadSaved("gymCustomPlans", [])
  );
  const [customColour, setCustomColour] = useState("green");

  const [boot] = useState(() =>
    tidyPrefs(
      migrateExercises(loadSaved("gymExercises", null)),
      loadSaved("gymSettings", {}),
      loadSaved("gymMuscleExercises", {})
    )
  );
  const [exercises, setExercises] = useState(boot.exercises);
  const [settings, setSettings] = useState(boot.settings);
  // Every visit starts at the default gym, unless a workout is mid-way somewhere else
  const [currentGymId, setCurrentGymId] = useState(
    () => loadSaved("activeWorkout", null)?.gymId || boot.settings.defaultGymId
  );
  const [startGymId, setStartGymId] = useState(null);
  const [showGymPicker, setShowGymPicker] = useState(false);
  const [gymDraft, setGymDraft] = useState("");
  const [gymToEdit, setGymToEdit] = useState(null);
  const [gymToDelete, setGymToDelete] = useState(null);
  const [newExercise, setNewExercise] = useState(null);
  const [customPart, setCustomPart] = useState("");
  const [addParts, setAddParts] = useState({});
  const [chartExercise, setChartExercise] = useState("");
  const [chartGymId, setChartGymId] = useState(null);
  // Exercises you've added to a muscle, by muscle id
  const [muscleExercises, setMuscleExercises] = useState(() =>
    loadSaved("gymMuscleExercises", {})
  );
  const [muscleId, setMuscleId] = useState(null);
  const [muscleSelection, setMuscleSelection] = useState([]);
  const [muscleDraft, setMuscleDraft] = useState("");
  const [pendingList, setPendingList] = useState(null);
  const [pickerMuscle, setPickerMuscle] = useState("all");
  const [showAuth, setShowAuth] = useState(false);
  const [authMode, setAuthMode] = useState("signin");
  const [newPassword, setNewPasswordDraft] = useState("");
  const [newPasswordError, setNewPasswordError] = useState("");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authMessage, setAuthMessage] = useState(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [showSignOut, setShowSignOut] = useState(false);

  // Plans and settings as they come back from the account
  const applyPrefs = useCallback((remote) => {
    const tidy = tidyPrefs(
      migrateExercises(remote.exercises || null),
      remote.settings || {},
      remote.muscleExercises || {}
    );
    const next = {
      exercises: tidy.exercises,
      customPlans: remote.customPlans || [],
      settings: tidy.settings,
      muscleExercises: remote.muscleExercises || {},
    };
    setExercises(next.exercises);
    setCustomPlans(next.customPlans);
    setSettings(next.settings);
    setMuscleExercises(next.muscleExercises);
    return next;
  }, []);

  const clearLocal = useCallback(() => {
    setWorkouts([]);
    applyPrefs({});
  }, [applyPrefs]);

  const cloud = useCloudSync({
    workouts,
    setWorkouts,
    prefs: { exercises, customPlans, settings, muscleExercises },
    setPrefs: applyPrefs,
    clearLocal,
  });

  useEffect(() => {
    localStorage.setItem("gymWorkouts", JSON.stringify(workouts));
  }, [workouts]);

  useEffect(() => {
    localStorage.setItem("gymExercises", JSON.stringify(exercises));
  }, [exercises]);
  useEffect(() => {
    localStorage.setItem("gymCustomPlans", JSON.stringify(customPlans));
  }, [customPlans]);
  useEffect(() => {
    localStorage.setItem("gymSettings", JSON.stringify(settings));
  }, [settings]);
  useEffect(() => {
    localStorage.setItem("gymMuscleExercises", JSON.stringify(muscleExercises));
  }, [muscleExercises]);

  // Save active workout to localStorage
  useEffect(() => {
    if (activeWorkout) {
      localStorage.setItem("activeWorkout", JSON.stringify(activeWorkout));
    } else {
      localStorage.removeItem("activeWorkout");
    }
  }, [activeWorkout]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [screen, muscleId]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const showUndo = (text, undo) => setToast({ text, undo, key: Date.now() });

  useEffect(() => {
    const el = bottomRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => setAtBottom(entry.isIntersecting));
    io.observe(el);
    return () => {
      io.disconnect();
      setAtBottom(false);
    };
  }, [screen, activeWorkout?.id]);

  // Exercises you've used yourself, in plans or in past workouts
  const getYourExercises = () => {
    const fromPlans = Object.values(exercises).flat();
    const fromHistory = workouts.flatMap((w) => w.exercises.map((e) => e.name));
    const fromCustom = customPlans.flatMap((p) => p.exercises);
    return [...new Set([...fromPlans, ...fromHistory, ...fromCustom])];
  };

  const getAllKnownExercises = () => {
    const fromMuscles = MUSCLES.flatMap((m) => [
      ...m.exercises,
      ...(muscleExercises[m.id] || []),
    ]);
    return [...new Set([...getYourExercises(), ...fromMuscles])].sort();
  };

  const gyms = settings.gyms;
  const gymId = gyms.some((g) => g.id === currentGymId) ? currentGymId : settings.defaultGymId;
  const gymName = (id) => gyms.find((g) => g.id === id)?.name || "Old gym";

  const isKnownExercise = (name) => {
    const lower = name.trim().toLowerCase();
    return getAllKnownExercises().some((e) => e.toLowerCase() === lower);
  };

  // "bench press" typed for a known exercise becomes "Bench Press", so it shares
  // that exercise's history instead of starting a separate one
  const canonicalName = (name) => {
    const clean = name.trim().replace(/\s+/g, " ");
    const lower = clean.toLowerCase();
    return getAllKnownExercises().find((e) => e.toLowerCase() === lower) || clean;
  };

  const hasName = (list, name) => list.some((e) => e.toLowerCase() === name.toLowerCase());

  // Past sessions of an exercise at one gym (any gym when null), newest first
  const getExerciseHistory = (exerciseName, atGym = gymId) =>
    workouts
      .filter((w) => atGym === null || gymOf(w) === atGym)
      .filter((w) => w.exercises.some((e) => e.name === exerciseName))
      .sort((a, b) => new Date(b.date) - new Date(a.date))
      .map((w) => ({
        date: w.date,
        gymId: w.gymId,
        sets: w.exercises.find((e) => e.name === exerciseName).sets,
      }))
      .filter((h) => completedSets(h.sets).length);

  // Defaults, most specific first: this exercise in this workout, this exercise in
  // every workout, the whole workout, then the app-wide settings
  const resolveDefaults = (st, type, name) => {
    const here = st.planTargets?.[type]?.[name] || {};
    const own = st.exerciseDefaults?.[name] || {};
    const plan = st.planDefaults?.[type] || {};
    return {
      sets: here.sets || own.sets || plan.sets || st.defaultSets,
      weight: here.weight ?? own.weight,
      jump: here.jump || own.jump || plan.jump || st.weightJump,
    };
  };
  const jumpFor = (name, type) => resolveDefaults(settings, type, name).jump;

  // Last time's sets and the suggestion for an exercise. With "same number of sets" on,
  // only sessions where you logged that many sets count, unless there aren't any yet
  const adviceFor = (name, atGym, defaults, st = settings) => {
    const all = getExerciseHistory(name, atGym);
    const same = all.filter((h) => completedSets(h.sets).length === defaults.sets);
    const history = st.compareBy === "last" || !same.length ? all : same;
    const last = history[0] || null;
    return {
      history,
      rec: recommend(name, history, defaults.jump),
      lastSets: last ? completedSets(last.sets) : null,
      lastDate: last?.date || null,
      // Set when that isn't the most recent session, so the workout can say so
      sameSets: last && last !== all[0] ? defaults.sets : null,
    };
  };

  // Change settings, then bring the workout in progress up to date: exercises whose
  // defaults moved get a fresh suggestion, unlogged sets take the new weight, and the
  // new number of sets if nothing's logged yet
  const changeSettings = (update) => {
    const next = update(settings);
    setSettings(next);
    if (!activeWorkout) return;
    const { type } = activeWorkout;
    const atGym = gymOf(activeWorkout);
    setActiveWorkout((w) => ({
      ...w,
      exercises: w.exercises.map((ex) => {
        const before = resolveDefaults(settings, type, ex.name);
        const after = resolveDefaults(next, type, ex.name);
        const same = ["sets", "weight", "jump"].every((k) => before[k] === after[k]);
        if (same && settings.compareBy === next.compareBy) return ex;
        const { history, rec, lastSets, lastDate, sameSets } = adviceFor(ex.name, atGym, after, next);
        const weight = rec ? rec.weight : completedSets(history[0]?.sets)[0]?.weight ?? after.weight;
        let sets = ex.sets.map((st) => (st.reps || weight == null ? st : { ...st, weight }));
        if (!sets.some((st) => st.reps))
          sets = Array.from({ length: after.sets }, (_, i) => sets[i] || { weight: weight || 0, reps: 0 });
        return { ...ex, rec, lastSets, lastDate, sameSets, sets };
      }),
    }));
  };

  // Settings objects keyed by plan or exercise; an empty value removes the key
  const withEntry = (obj, key, value) => {
    const { [key]: _old, ...rest } = obj || {};
    return Object.keys(value).length ? { ...rest, [key]: value } : rest;
  };
  const cleanDefaults = (d) =>
    Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined && v !== null && v !== ""));

  // scope is a workout type for "this workout", or "all" for every workout
  const storedDefaults = (st, name, scope) =>
    (scope === "all" ? st.exerciseDefaults?.[name] : st.planTargets?.[scope]?.[name]) || {};
  const withDefaults = (st, name, scope, d) =>
    scope === "all"
      ? { ...st, exerciseDefaults: withEntry(st.exerciseDefaults, name, d) }
      : {
          ...st,
          planTargets: withEntry(st.planTargets, scope, withEntry(st.planTargets?.[scope], name, d)),
        };

  const saveExerciseDefaults = (name, d, scope = "all") =>
    changeSettings((st) => withDefaults(st, name, scope, cleanDefaults(d)));
  const savePlanDefaults = (type, d) =>
    changeSettings((st) => ({ ...st, planDefaults: withEntry(st.planDefaults, type, cleanDefaults(d)) }));

  const defaultsFields = (d = {}) => ({
    sets: d.sets ? String(d.sets) : "",
    weight: d.weight != null ? String(d.weight) : "",
    jump: d.jump ? String(d.jump) : "",
  });

  // One exercise's defaults; from a workout or plan it starts on "this workout".
  // back is the workout defaults sheet to return to
  const openDefaults = (name, type = null, back = null) =>
    setDefaultsEditor({
      name: name || "",
      fixedName: !!name,
      type,
      scope: type || "all",
      back,
      error: "",
      ...defaultsFields(storedDefaults(settings, name, type || "all")),
    });
  const closeDefaults = () => {
    if (defaultsEditor?.back) setPlanEditor(defaultsEditor.back);
    setDefaultsEditor(null);
  };

  // A whole workout's defaults
  const openPlanDefaults = (type) =>
    setPlanEditor({ type, error: "", ...defaultsFields(settings.planDefaults?.[type]) });

  // The exercises a workout's defaults sheet lists
  const planExerciseNames = (type) =>
    activeWorkout?.type === type
      ? [...new Set(activeWorkout.exercises.map((e) => e.name))]
      : planNamesFor(type);

  // Checks typed defaults; returns numbers (or undefined when blank) or an error
  const readDefaults = (d) => {
    const num = (v) => (v === "" ? undefined : Number(v));
    const sets = num(d.sets);
    const weight = num(d.weight ?? "");
    const jump = num(d.jump);
    if (sets !== undefined && !(Number.isInteger(sets) && sets >= 1 && sets <= 10))
      return { error: "Sets should be a whole number from 1 to 10." };
    if (weight !== undefined && !(Number.isFinite(weight) && weight >= 0 && weight <= 1000))
      return { error: "Starting weight should be a number of kg." };
    if (jump !== undefined && !(Number.isFinite(jump) && jump > 0 && jump <= 50))
      return { error: "Weight jump should be more than 0 kg." };
    return { sets, weight, jump };
  };

  // Quick picks for the weight jump, or any amount typed in; blank uses the fallback
  const jumpField = (value, onChange, id, fallback) => (
    <div>
      <label className="label" htmlFor={id}>
        Weight jump (kg)
      </label>
      <div className="segmented-wrap">
        <Segmented
          label="Weight jump in kg"
          options={JUMP_OPTIONS}
          value={value === "" ? null : Number(value)}
          onChange={(v) => onChange(String(v))}
        />
      </div>
      <input
        id={id}
        className="field num"
        style={{ marginTop: 8 }}
        type="number"
        inputMode="decimal"
        step="any"
        min="0"
        value={value}
        placeholder={`${fallback} if blank`}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );

  // A muscle workout passes the exercises picked for it
  const handleWorkoutStart = (type, list = null) => {
    setPendingWorkoutType(type);
    setStartGymId(gymId);
    setPendingList(list);
    const now = new Date();
    setSelectedDate(now.toISOString().split("T")[0]);
    setSelectedTime(now.toTimeString().slice(0, 5));
    setShowDatePicker(true);
  };

  const buildExerciseEntry = (exerciseName, atGym, planId) => {
    // Sets, starting weight and weight jump from this workout's or the exercise's defaults
    const defaults = resolveDefaults(settings, planId, exerciseName);
    const { history, rec, lastSets, lastDate, sameSets } = adviceFor(exerciseName, atGym, defaults);
    // Weights don't carry between gyms, but show what you did elsewhere
    const away = history.length
      ? null
      : getExerciseHistory(exerciseName, null).find((h) => gymOf(h) !== atGym);
    // Pre-fill the recommended weight only. Reps start blank so every set is
    // something you typed, and Finish can spot any you forgot
    // A plan's starting weight only fills in until there's history to go on
    const startWeight = defaults.weight ?? 0;
    const sets = Array.from({ length: defaults.sets }, (_, i) => {
      const prev = lastSets?.[i] || lastSets?.[lastSets.length - 1];
      return { weight: rec ? rec.weight : prev?.weight || startWeight, reps: 0 };
    });
    return {
      id: Date.now() + Math.random(),
      name: exerciseName,
      sets,
      lastSets,
      lastDate,
      sameSets,
      rec,
      elsewhere: away ? { gym: gymName(gymOf(away)), sets: completedSets(away.sets) } : null,
    };
  };

  const startWorkout = (type) => {
    const list =
      pendingList ||
      exercises[type] ||
      customPlans.find((p) => p.id === type)?.exercises ||
      [];
    const atGym = startGymId || gymId;
    const workoutExercises = list.map((n) => buildExerciseEntry(n, atGym, type));
    const workoutDate =
      selectedDate && selectedTime
        ? new Date(`${selectedDate}T${selectedTime}`).toISOString()
        : new Date().toISOString();
    setActiveWorkout({
      id: Date.now(),
      type,
      date: workoutDate,
      gymId: atGym,
      exercises: workoutExercises,
    });
    setCurrentGymId(atGym);
    setScreen("workout");
    setPickerMuscle(muscleFromType(type)?.id || "all");
    setPendingList(null);
    setMuscleSelection([]);
    setShowDatePicker(false);
    setSelectedDate("");
    setSelectedTime("");
  };

  const updateSet = (exId, setIdx, field, value) => {
    setActiveWorkout((aw) => ({
      ...aw,
      exercises: aw.exercises.map((ex) => {
        if (ex.id !== exId) return ex;
        const ns = [...ex.sets];
        ns[setIdx] = { ...ns[setIdx], [field]: parseFloat(value) || 0 };
        return { ...ex, sets: ns };
      }),
    }));
  };

  // Rest timer: lives on the workout so it survives a reload and ends with the workout
  const audioRef = useRef(null);
  // Browsers only allow sound after a tap, so get it ready when you tap into reps
  const primeSound = () => {
    if (!settings.restTimer || audioRef.current) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) audioRef.current = new Ctx();
    } catch {
      audioRef.current = null;
    }
  };
  const startRest = (seconds = settings.restSeconds) =>
    setActiveWorkout((aw) => aw && { ...aw, rest: { endsAt: Date.now() + seconds * 1000, total: seconds } });
  const adjustRest = (by) =>
    setActiveWorkout((aw) => {
      if (!aw?.rest) return aw;
      const endsAt = Math.max(Date.now() + 1000, aw.rest.endsAt + by * 1000);
      return { ...aw, rest: { endsAt, total: Math.max(aw.rest.total, (endsAt - Date.now()) / 1000) } };
    });
  const stopRest = useCallback(
    () => setActiveWorkout((aw) => (aw?.rest ? { ...aw, rest: null } : aw)),
    []
  );
  const restOver = useCallback(() => {
    try {
      navigator.vibrate?.([200, 100, 200]);
    } catch {}
    const ctx = audioRef.current;
    if (!ctx) return;
    try {
      ctx.resume?.();
      [0, 0.25].forEach((at) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.25, ctx.currentTime + at);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + at + 0.2);
        osc.connect(gain).connect(ctx.destination);
        osc.start(ctx.currentTime + at);
        osc.stop(ctx.currentTime + at + 0.2);
      });
    } catch {}
  }, []);

  const addSet = (exId) => {
    setActiveWorkout((aw) => ({
      ...aw,
      exercises: aw.exercises.map((ex) => {
        if (ex.id !== exId) return ex;
        const last = ex.sets[ex.sets.length - 1];
        return {
          ...ex,
          sets: [...ex.sets, { weight: last?.weight || 0, reps: 0 }],
        };
      }),
    }));
  };

  const changeExercise = (exId, change) =>
    setActiveWorkout((aw) =>
      aw && { ...aw, exercises: aw.exercises.map((ex) => (ex.id === exId ? change(ex) : ex)) }
    );

  const removeSet = (exId, setIdx) => {
    const ex = activeWorkout.exercises.find((e) => e.id === exId);
    if (!ex || ex.sets.length <= 1) return;
    const removed = ex.sets[setIdx];
    changeExercise(exId, (e) => ({ ...e, sets: e.sets.filter((_, i) => i !== setIdx) }));
    showUndo(`Removed set ${setIdx + 1} of ${ex.name}`, () =>
      changeExercise(exId, (e) => {
        const sets = [...e.sets];
        sets.splice(setIdx, 0, removed);
        return { ...e, sets };
      })
    );
  };

  const removeExercise = (exId) => {
    const index = activeWorkout.exercises.findIndex((ex) => ex.id === exId);
    const removed = activeWorkout.exercises[index];
    setActiveWorkout((aw) => ({
      ...aw,
      exercises: aw.exercises.filter((ex) => ex.id !== exId),
    }));
    showUndo(`Removed ${removed.name}`, () =>
      setActiveWorkout((aw) => {
        if (!aw) return aw;
        const exs = [...aw.exercises];
        exs.splice(Math.min(index, exs.length), 0, removed);
        return { ...aw, exercises: exs };
      })
    );
  };

  // Swap an exercise with the one above (-1) or below (+1)
  const moveExercise = (exId, by) =>
    setActiveWorkout((aw) => {
      const exs = [...aw.exercises];
      const i = exs.findIndex((ex) => ex.id === exId);
      const j = i + by;
      if (i < 0 || j < 0 || j >= exs.length) return aw;
      [exs[i], exs[j]] = [exs[j], exs[i]];
      return { ...aw, exercises: exs };
    });

  const openExercisePicker = (at) => {
    setAddExerciseAt(at);
    setAddExerciseSearch("");
    setShowAddExerciseModal(true);
  };

  // A new exercise needs a body part: the filter picked, or ask
  const insertExercise = (name, part = null) => {
    const isNew = !isKnownExercise(name);
    const muscle = part || (pickerMuscle !== "all" ? pickerMuscle : null);
    if (isNew && !muscle) return setNewExercise(name);
    if (isNew) setMuscleExercises(assignMuscle(muscleExercises, name, muscle));
    setNewExercise(null);
    const entry = buildExerciseEntry(name, gymOf(activeWorkout), activeWorkout.type);
    setActiveWorkout((aw) => {
      const exs = [...aw.exercises];
      if (addExerciseAt === "end") {
        exs.push(entry);
      } else {
        exs.splice(addExerciseAt, 0, entry);
      }
      return { ...aw, exercises: exs };
    });
    setShowAddExerciseModal(false);
    setAddExerciseSearch("");
    setAddExerciseAt(null);
  };

  // Days and custom plans have a default list; muscle workouts are picked fresh each time
  const defaultListFor = (type) =>
    DAYS.some((d) => d.id === type)
      ? exercises[type] || []
      : customPlans.find((p) => p.id === type)?.exercises || null;

  const workoutNames = (w) => [...new Set(w.exercises.map((ex) => ex.name))];

  const saveAsDefault = () => {
    const { type } = activeWorkout;
    const names = workoutNames(activeWorkout);
    if (DAYS.some((d) => d.id === type)) setExercises({ ...exercises, [type]: names });
    else setCustomPlans(customPlans.map((p) => (p.id === type ? { ...p, exercises: names } : p)));
    setConfirmDefault(false);
  };

  const countEmptySets = (w) =>
    w.exercises.reduce((n, ex) => n + ex.sets.filter((st) => !st.reps).length, 0);

  // Sets with no reps get a check first, then are left out
  const finishWorkout = (confirmed = false) => {
    const empty = countEmptySets(activeWorkout);
    if (empty && !confirmed) return setEmptySetCount(empty);
    setEmptySetCount(0);
    // Advice and last-time figures are worked out fresh each session, so only keep the sets
    const { rest: _rest, ...finished } = activeWorkout;
    const done = {
      ...finished,
      exercises: activeWorkout.exercises.map(({ id, name, sets }) => ({
        id,
        name,
        sets: completedSets(sets),
      })),
    };
    setWorkouts([done, ...workouts]);
    cloud.saveWorkout(done);
    setActiveWorkout(null);
    setScreen(muscleFromType(done.type) ? "muscle" : "home");
  };

  const cancelWorkout = () => {
    setActiveWorkout(null);
    setShowCancelModal(false);
    setScreen("home");
  };

  // Editing a past workout works on a copy until you save
  const startEditing = (w) =>
    setEditing({
      ...w,
      exercises: w.exercises.map((ex) => ({ ...ex, sets: ex.sets.map((st) => ({ ...st })) })),
    });

  const changeEditing = (exIdx, change) =>
    setEditing((e) => ({
      ...e,
      exercises: e.exercises.map((ex, i) => (i === exIdx ? { ...ex, sets: change(ex.sets) } : ex)),
    }));

  const saveEditing = () => {
    const updated = {
      ...editing,
      exercises: editing.exercises.map((ex) => ({ ...ex, sets: completedSets(ex.sets) })),
    };
    setWorkouts(workouts.map((w) => (w.id === updated.id ? updated : w)));
    cloud.saveWorkout(updated);
    setEditing(null);
  };

  const deleteWorkout = (id) => {
    const removed = workouts.find((w) => w.id === id);
    setWorkouts(workouts.filter((w) => w.id !== id));
    cloud.removeWorkout(id);
    setWorkoutToDelete(null);
    showUndo(`Deleted ${getWorkoutLabel(removed.type)} workout`, () => {
      setWorkouts((ws) =>
        [removed, ...ws.filter((w) => w.id !== id)].sort(
          (a, b) => new Date(b.date) - new Date(a.date)
        )
      );
      cloud.saveWorkout(removed);
    });
  };

  const openMuscle = (id) => {
    setMuscleId(id);
    setMuscleSelection([]);
    setMuscleDraft("");
    setScreen("muscle");
  };

  const toggleMuscleExercise = (name) =>
    setMuscleSelection((sel) =>
      sel.includes(name) ? sel.filter((n) => n !== name) : [...sel, name]
    );

  const addMuscleExercise = () => {
    const name = muscleDraft.trim();
    if (!name) return;
    const list = exercisesForMuscle(muscleId, muscleExercises, getYourExercises());
    const existing = list.find((e) => e.toLowerCase() === name.toLowerCase());
    if (!existing)
      setMuscleExercises(assignMuscle(muscleExercises, name, muscleId));
    setMuscleSelection((sel) => (sel.includes(existing || name) ? sel : [...sel, existing || name]));
    setMuscleDraft("");
  };

  const removeMuscleExercise = (id, name) => {
    setMuscleExercises({
      ...muscleExercises,
      [id]: (muscleExercises[id] || []).filter((e) => e !== name),
    });
    setMuscleSelection((sel) => sel.filter((n) => n !== name));
  };

  // Completed sets per muscle since a date, and when each was last trained
  const getMuscleStats = (since) => {
    const stats = Object.fromEntries(
      MUSCLES.map((m) => [m.id, { sets: 0, sessions: 0, last: null }])
    );
    workouts.forEach((w) => {
      const hit = new Set();
      w.exercises.forEach((ex) => {
        const n = completedSets(ex.sets).length;
        if (!n) return;
        musclesFor(ex.name, muscleExercises).forEach((id) => {
          if (!stats[id]) return;
          if (!stats[id].last || new Date(w.date) > new Date(stats[id].last))
            stats[id].last = w.date;
          if (new Date(w.date) >= since) {
            stats[id].sets += n;
            hit.add(id);
          }
        });
      });
      hit.forEach((id) => stats[id].sessions++);
    });
    return stats;
  };

  const submitAuth = async (e) => {
    e.preventDefault();
    const email = authEmail.trim();
    if (authMode === "reset") {
      if (!email) return setAuthMessage({ error: "Enter your email." });
      setAuthBusy(true);
      setAuthMessage(await cloud.resetPassword(email));
      setAuthBusy(false);
      return;
    }
    if (!email || !authPassword)
      return setAuthMessage({ error: "Enter your email and a password." });
    setAuthBusy(true);
    setAuthMessage(null);
    if (authMode === "signin") {
      const error = await cloud.signIn(email, authPassword);
      if (error) setAuthMessage({ error });
      else closeAuth();
    } else {
      const result = await cloud.signUp(email, authPassword);
      if (result.error || result.notice) {
        setAuthMessage(result);
        if (result.notice) setAuthMode("signin");
      } else closeAuth();
    }
    setAuthBusy(false);
  };

  const closeAuth = () => {
    setShowAuth(false);
    setAuthPassword("");
    setAuthMessage(null);
    if (authMode === "reset") setAuthMode("signin");
  };

  const submitNewPassword = async (e) => {
    e.preventDefault();
    if (newPassword.length < 6) return setNewPasswordError("Use at least 6 characters.");
    setAuthBusy(true);
    const error = await cloud.setNewPassword(newPassword);
    setAuthBusy(false);
    if (error) return setNewPasswordError(error);
    setNewPasswordDraft("");
    setNewPasswordError("");
  };

  const AUTH_TITLE = { signin: "Sign in", signup: "Create account", reset: "Reset password" };

  const addExerciseToList = (type) => {
    const name = canonicalName(addDrafts[type] || "");
    const part = addParts[type];
    if (!name || !part) return;
    const list = exercises[type] || [];
    if (!hasName(list, name)) setExercises({ ...exercises, [type]: [...list, name] });
    setMuscleExercises(assignMuscle(muscleExercises, name, part));
    setAddDrafts({ ...addDrafts, [type]: "" });
  };

  const setExercisePart = (name, part) =>
    setMuscleExercises(assignMuscle(muscleExercises, name, part));

  const addGym = () => {
    const name = gymDraft.trim();
    if (!name) return;
    const gym = { id: `gym_${Date.now()}`, name };
    setSettings({ ...settings, gyms: [...gyms, gym] });
    setGymDraft("");
    return gym;
  };

  const renameGym = () => {
    const name = gymToEdit.name.trim();
    if (name)
      setSettings({
        ...settings,
        gyms: gyms.map((g) => (g.id === gymToEdit.id ? { ...g, name } : g)),
      });
    setGymToEdit(null);
  };

  const deleteGym = (id) => {
    const rest = gyms.filter((g) => g.id !== id);
    setSettings({
      ...settings,
      gyms: rest,
      defaultGymId: settings.defaultGymId === id ? rest[0].id : settings.defaultGymId,
    });
    if (currentGymId === id) setCurrentGymId(null);
    setGymToDelete(null);
  };

  const partOf = (name) => musclesFor(name, muscleExercises)[0] || "";

  const partOptions = (
    <>
      {MUSCLES.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name}
        </option>
      ))}
    </>
  );

  const gymWorkoutCount = (id) => workouts.filter((w) => gymOf(w) === id).length;

  const deleteExercise = (type, name) => {
    setExercises({
      ...exercises,
      [type]: exercises[type].filter((e) => e !== name),
    });
    setExerciseToDelete(null);
  };

  const openCustomModal = (idx = null) => {
    setEditingCustom(idx);
    setCustomName(idx !== null ? customPlans[idx].name : "");
    setCustomExercises(idx !== null ? [...customPlans[idx].exercises] : []);
    setCustomColour(
      idx !== null
        ? customPlans[idx].colour || "white"
        : nextFreeColour(customPlans.map((p) => p.colour))
    );
    setCustomExerciseInput("");
    setCustomError("");
    setShowCustomModal(true);
  };

  const closeCustomModal = () => {
    setShowCustomModal(false);
    setEditingCustom(null);
  };

  const addCustomExercise = () => {
    const name = canonicalName(customExerciseInput);
    if (!name) return;
    if (hasName(customExercises, name)) return setCustomError(`${name} is already in this plan.`);
    if (!isKnownExercise(name)) {
      if (!customPart) return setCustomError(`Pick which body part ${name} works.`);
      setMuscleExercises(assignMuscle(muscleExercises, name, customPart));
    }
    setCustomExercises([...customExercises, name]);
    setCustomExerciseInput("");
    setCustomPart("");
    setCustomError("");
  };

  const saveCustomPlan = () => {
    if (!customName.trim()) return setCustomError("Give the plan a name.");
    if (!customExercises.length)
      return setCustomError("Add at least one exercise.");
    if (editingCustom !== null) {
      const u = [...customPlans];
      u[editingCustom] = {
        ...u[editingCustom],
        name: customName.trim(),
        exercises: customExercises,
        colour: customColour,
      };
      setCustomPlans(u);
    } else {
      setCustomPlans([
        ...customPlans,
        {
          id: `custom_${Date.now()}`,
          name: customName.trim(),
          exercises: customExercises,
          colour: customColour,
        },
      ]);
    }
    setCustomName("");
    setCustomExercises([]);
    setCustomExerciseInput("");
    closeCustomModal();
  };

  const planNamesFor = (id) =>
    exercises[id] || customPlans.find((p) => p.id === id)?.exercises || [];

  // Save a pasted or uploaded list as a new plan, or over an existing one
  const savePlanList = ({ name, colour, rows }) => {
    const names = rows.map((r) => r.name);
    let added = muscleExercises;
    rows.forEach((r) => {
      if (r.part && (r.isNew || partOf(r.name) !== r.part))
        added = assignMuscle(added, r.name, r.part);
    });
    setMuscleExercises(added);
    const targets = Object.fromEntries(
      rows
        .filter((r) => r.sets || r.weight != null)
        .map((r) => [
          r.name,
          { ...(r.sets ? { sets: r.sets } : {}), ...(r.weight != null ? { weight: r.weight } : {}) },
        ])
    );
    let id = listEditor.planId;
    if (!id) {
      id = `custom_${Date.now()}`;
      setCustomPlans([...customPlans, { id, name, exercises: names, colour }]);
    } else if (DAYS.some((d) => d.id === id)) {
      setExercises({ ...exercises, [id]: names });
    } else {
      setCustomPlans(customPlans.map((p) => (p.id === id ? { ...p, exercises: names } : p)));
    }
    // A list has no weight jump column, so keep any set for this workout
    setSettings((s) => {
      const kept = { ...targets };
      Object.entries(s.planTargets?.[id] || {}).forEach(([n, t]) => {
        if (t.jump && names.includes(n)) kept[n] = { ...kept[n], jump: t.jump };
      });
      return { ...s, planTargets: { ...(s.planTargets || {}), [id]: kept } };
    });
    setListEditor(null);
  };

  const deleteCustomPlan = (id) => {
    setSettings((s) => {
      const { [id]: _gone, ...rest } = s.planTargets || {};
      const { [id]: _plan, ...plans } = s.planDefaults || {};
      return { ...s, planTargets: rest, planDefaults: plans };
    });
    setCustomPlans(customPlans.filter((p) => p.id !== id));
    setPlanToDelete(null);
  };

  const getDay = (type) => [...DAYS, ...OLD_DAYS].find((d) => d.id === type);

  // A plan's own colour if it has one, otherwise its day's or muscle's plate
  const toneOf = (type) =>
    toneOfColour(customPlans.find((p) => p.id === type)?.colour) || toneFor(type);

  const getWorkoutLabel = (type) => {
    if (getDay(type)) return getDay(type).name;
    if (muscleFromType(type)) return muscleFromType(type).name;
    if (type === "push") return "Push";
    if (type === "pull") return "Pull";
    return customPlans.find((p) => p.id === type)?.name || "Custom";
  };

  // One workout's logged sets, and how many beat the previous session of the
  // same exercise at the same gym
  const tallySets = (w) => {
    let sets = 0,
      up = 0,
      exercisesDone = 0;
    w.exercises.forEach((ex) => {
      const done = completedSets(ex.sets);
      sets += done.length;
      if (done.length) exercisesDone++;
      const prev = workouts
        .filter(
          (o) =>
            gymOf(o) === gymOf(w) &&
            new Date(o.date) < new Date(w.date) &&
            o.exercises.some((e) => e.name === ex.name && completedSets(e.sets).length)
        )
        .sort((a, b) => new Date(b.date) - new Date(a.date))[0];
      const prevSets = prev
        ? completedSets(prev.exercises.find((e) => e.name === ex.name).sets)
        : [];
      done.forEach((st, i) => {
        if (prevSets[i] && compareSet(st, prevSets[i]) === "up") up++;
      });
    });
    return { sets, up, exercisesDone };
  };

  // What friends see of a workout: its name and three counts, nothing else
  const summariseWorkout = (w) => {
    const tally = tallySets(w);
    return {
      label: getWorkoutLabel(w.type),
      exercise_count: tally.exercisesDone,
      set_count: tally.sets,
      sets_up: tally.up,
    };
  };

  const onFriendsCalendar = screen === "calendar" && calendarView === "Friends";
  const friends = useFriends({
    user: cloud.user,
    workouts,
    summarise: summariseWorkout,
    canPublish: cloud.status === "synced",
    active: screen === "friends" || onFriendsCalendar,
  });

  // This week (from Monday) against last week, and sets that beat the previous session
  const getWeekSummary = () => {
    const monday = startOfDay(new Date());
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const lastMonday = new Date(monday);
    lastMonday.setDate(lastMonday.getDate() - 7);
    const inRange = (w, from, to) => new Date(w.date) >= from && (!to || new Date(w.date) < to);
    const thisWeek = workouts.filter((w) => inRange(w, monday));
    let sets = 0,
      up = 0;
    thisWeek.forEach((w) => {
      const tally = tallySets(w);
      sets += tally.sets;
      up += tally.up;
    });
    return {
      workouts: thisWeek.length,
      lastWeek: workouts.filter((w) => inRange(w, lastMonday, monday)).length,
      sets,
      up,
    };
  };

  const getLastDone = (type) => {
    const last = workouts
      .filter((w) => w.type === type)
      .sort((a, b) => new Date(b.date) - new Date(a.date))[0];
    return last ? relativeDay(last.date) : null;
  };

  const getCalendarData = () => {
    const base = new Date();
    const view = new Date(base.getFullYear(), base.getMonth() + monthOffset, 1);
    const cm = view.getMonth(),
      cy = view.getFullYear();
    const daysInMonth = new Date(cy, cm + 1, 0).getDate();
    // Weeks start on Monday
    const startDow = (view.getDay() + 6) % 7;
    const wDates = workouts.reduce((acc, w) => {
      const d = new Date(w.date).toDateString();
      if (!acc[d]) acc[d] = [];
      acc[d].push(w.type);
      return acc;
    }, {});
    return { daysInMonth, startDow, wDates, cm, cy };
  };

  // Training split: the three days by plate colour, plans with their own
  // colour, then everything else
  const SPLIT = [
    ...DAYS.map((d) => ({ key: d.tone, tone: d.tone, name: d.name })),
    ...customPlans
      .filter((p) => p.colour)
      .map((p) => ({ key: p.id, tone: toneOfColour(p.colour), name: p.name })),
    { key: "other", tone: "other", name: "Other" },
  ];

  const splitKeyOf = (type) => {
    if (customPlans.some((p) => p.id === type && p.colour)) return type;
    const tone = toneFor(type);
    return DAYS.some((d) => d.tone === tone) ? tone : "other";
  };

  const countByTone = (list) =>
    SPLIT.map((s) => ({
      ...s,
      count: list.filter((w) => splitKeyOf(w.type) === s.key).length,
    }));

  const getInsights = () => {
    const ago = new Date();
    ago.setDate(ago.getDate() - 28);
    const last4 = workouts.filter((w) => new Date(w.date) >= ago);
    return { split: countByTone(last4), total: last4.length };
  };

  const getWeeks = (n = 8) => {
    const monday = startOfDay(new Date());
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    return Array.from({ length: n }, (_, i) => {
      const start = new Date(monday);
      start.setDate(start.getDate() - (n - 1 - i) * 7);
      const end = new Date(start);
      end.setDate(end.getDate() + 7);
      const ws = workouts.filter((w) => {
        const d = new Date(w.date);
        return d >= start && d < end;
      });
      return { start, split: countByTone(ws), total: ws.length };
    });
  };

  const filteredKnown = (
    pickerMuscle === "all"
      ? getAllKnownExercises()
      : exercisesForMuscle(pickerMuscle, muscleExercises, getYourExercises())
  ).filter((e) => e.toLowerCase().includes(addExerciseSearch.toLowerCase()));

  const plans = [
    ...DAYS.map((d) => ({
      id: d.id,
      name: d.name,
      sub: d.desc,
      exercises: exercises[d.id] || [],
    })),
    ...customPlans.map((p) => ({ id: p.id, name: p.name, sub: null, exercises: p.exercises })),
  ];

  // Pinned plans go first, in the order they were pinned
  const pinned = (settings.pinnedPlans || []).filter((id) => plans.some((p) => p.id === id));
  const trainPlans = [
    ...pinned.map((id) => plans.find((p) => p.id === id)),
    ...plans.filter((p) => !pinned.includes(p.id)),
  ];

  const togglePin = (id) =>
    setSettings((st) => {
      const list = st.pinnedPlans || [];
      return {
        ...st,
        pinnedPlans: list.includes(id) ? list.filter((p) => p !== id) : [...list, id],
      };
    });

  return (
    <ToneContext.Provider value={toneOf}>
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          {screen === "workout" ? (
            <>
              <button
                className="icon-btn"
                onClick={() => setShowCancelModal(true)}
                aria-label="Leave workout"
              >
                <ArrowLeft size={22} />
              </button>
              {activeWorkout && (
                <div className="workout-title">
                  <Disc type={activeWorkout.type} size={24} />
                  <span>{getWorkoutLabel(activeWorkout.type)}</span>
                </div>
              )}
              {activeWorkout &&
                defaultListFor(activeWorkout.type) &&
                (() => {
                  const isDefault =
                    JSON.stringify(workoutNames(activeWorkout)) ===
                    JSON.stringify(defaultListFor(activeWorkout.type));
                  return (
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => setConfirmDefault(true)}
                      disabled={isDefault || !activeWorkout.exercises.length}
                    >
                      {isDefault ? "Default" : "Set default"}
                    </button>
                  );
                })()}
              <button
                className="btn btn-primary btn-sm"
                onClick={() => finishWorkout()}
                style={atBottom ? { visibility: "hidden" } : undefined}
                aria-hidden={atBottom || undefined}
                tabIndex={atBottom ? -1 : undefined}
              >
                Finish
              </button>
            </>
          ) : (
            <>
              <div className="brand">
                <Disc type="chest" size={22} />
                Gym Tracker
              </div>
              <nav className="tabs" aria-label="Main">
                {TABS.map(([s, label, Icon]) => (
                  <button
                    key={s}
                    className="tab"
                    onClick={() => setScreen(s)}
                    aria-current={
                      screen === s ||
                      (s === "home" && screen === "muscle") ||
                      (s === "manage" && screen === "friends")
                        ? "page"
                        : undefined
                    }
                  >
                    <Icon size={20} aria-hidden="true" />
                    {label}
                  </button>
                ))}
              </nav>
            </>
          )}
        </div>
      </header>

      <main className="page">
        {screen === "home" && (
          <>
            <div className="page-head">
              <div>
                <h1 className="page-title">Train</h1>
                <p className="page-meta">
                  {new Date().toLocaleDateString(undefined, {
                    weekday: "long",
                    day: "numeric",
                    month: "long",
                  })}
                </p>
                <button
                  className="gym-switch"
                  onClick={() => setShowGymPicker(true)}
                  aria-label={`Gym: ${gymName(gymId)}. Change gym`}
                >
                  <MapPin size={15} aria-hidden="true" />
                  {gymName(gymId)}
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              </div>
            </div>

            {workouts.length > 0 &&
              (() => {
                const week = getWeekSummary();
                return (
                  <section className="panel week-summary" aria-label="This week">
                    <div className="stat-row">
                      <div>
                        <span className="stat-value num">{week.workouts}</span>
                        <span className="stat-label">
                          {week.workouts === 1 ? "Workout" : "Workouts"} this week
                        </span>
                      </div>
                      <div>
                        <span className="stat-value num">{week.sets}</span>
                        <span className="stat-label">Sets logged</span>
                      </div>
                      <div>
                        <span className={`stat-value num${week.up ? " up" : ""}`}>{week.up}</span>
                        <span className="stat-label">Sets up on last time</span>
                      </div>
                    </div>
                    <p className="hint week-compare">
                      {week.lastWeek === 0
                        ? "Nothing logged last week."
                        : `Last week: ${plural(week.lastWeek, "workout")}.`}
                    </p>
                    {new Date().getDay() === 0 &&
                      settings.sundaySummary !== false &&
                      (() => {
                        // Sunday: how the week went for each body part
                        const monday = startOfDay(new Date());
                        monday.setDate(monday.getDate() - 6);
                        const stats = getMuscleStats(monday);
                        const hit = MUSCLES.filter((m) => stats[m.id].sets > 0).sort(
                          (a, b) => stats[b.id].sets - stats[a.id].sets
                        );
                        const missed = MUSCLES.filter((m) => !stats[m.id].sets);
                        const top = Math.max(1, ...hit.map((m) => stats[m.id].sets));
                        return (
                          <div className="week-muscles">
                            <h3 className="week-muscles-title">Sets per body part this week</h3>
                            {hit.length === 0 ? (
                              <p className="hint">No sets logged this week yet.</p>
                            ) : (
                              <ul className="week-muscle-list">
                                {hit.map((m) => (
                                  <li key={m.id}>
                                    <span className="muscle-bar-name">{m.name}</span>
                                    <span className="muscle-bar" aria-hidden="true">
                                      <span
                                        className={`tone-${m.tone}`}
                                        style={{ width: `${(stats[m.id].sets / top) * 100}%` }}
                                      />
                                    </span>
                                    <span className="muscle-bar-count num">{stats[m.id].sets}</span>
                                  </li>
                                ))}
                              </ul>
                            )}
                            {hit.length > 0 && missed.length > 0 && (
                              <p className="hint week-missed">
                                Not hit: {missed.map((m) => m.name).join(", ")}
                              </p>
                            )}
                          </div>
                        );
                      })()}
                  </section>
                );
              })()}

            {workouts.length === 0 && (
              <p className="hint" style={{ marginBottom: 14 }}>
                Pick a workout or a body part to log your first session. Next time, the
                app suggests your weights from the last one.
              </p>
            )}

            <section aria-labelledby="workouts-title">
            <div className="section-head">
              <h2 className="section-title" id="workouts-title">
                Workouts
              </h2>
            </div>
            <div className="list">
              {trainPlans.map((plan) => {
                const lastDone = getLastDone(plan.id);
                const isPinned = pinned.includes(plan.id);
                return (
                  <div key={plan.id} className="row plan-row">
                    <button className="plan-open" onClick={() => handleWorkoutStart(plan.id)}>
                      <Disc type={plan.id} />
                      <span className="row-main">
                        <span className="row-title">{plan.name}</span>
                        {plan.sub && <span className="row-sub">{plan.sub}</span>}
                        <span className="row-sub row-sub-quiet">
                          {plural(plan.exercises.length, "exercise")}
                          {lastDone ? ` · ${lastDone}` : ""}
                        </span>
                      </span>
                    </button>
                    <button
                      className={`icon-btn pin-btn${isPinned ? " pinned" : ""}`}
                      onClick={() => togglePin(plan.id)}
                      aria-pressed={isPinned}
                      aria-label={isPinned ? `Unpin ${plan.name}` : `Pin ${plan.name} to the top`}
                    >
                      <Pin size={17} />
                    </button>
                  </div>
                );
              })}
              <button className="row row-new" onClick={() => openCustomModal()}>
                <span className="new-icon">
                  <Plus size={16} aria-hidden="true" />
                </span>
                New plan
              </button>
            </div>
            </section>

            {(() => {
              const ago = startOfDay(new Date());
              ago.setDate(ago.getDate() - 6);
              const stats = getMuscleStats(ago);
              return (
                <section className="section" aria-labelledby="muscles-title">
                  <div className="section-head">
                    <h2 className="section-title" id="muscles-title">
                      Body parts
                    </h2>
                  </div>
                  <div className="muscle-grid">
                    {MUSCLES.map((m) => {
                      const st = stats[m.id];
                      return (
                        <button key={m.id} className="muscle-tile" onClick={() => openMuscle(m.id)}>
                          <Disc type={MUSCLE_TYPE_PREFIX + m.id} size={26} />
                          <span className="muscle-name">{m.name}</span>
                          <span className="muscle-sub">
                            {st.last ? relativeDay(st.last) : "Not trained yet"}
                          </span>
                          {st.sets > 0 && (
                            <span className="muscle-sub num">
                              {plural(st.sets, "set")} this week
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </section>
              );
            })()}

            {workouts.length > 0 && (
              <section className="section">
                <div className="section-head">
                  <h2 className="section-title">Recent</h2>
                  <button className="btn btn-secondary btn-sm" onClick={() => setScreen("history")}>
                    All history
                  </button>
                </div>
                <div className="list">
                  {workouts.slice(0, 5).map((w) => (
                    <div key={w.id} className="row">
                      <Disc type={w.type} size={24} />
                      <div className="row-main">
                        <div className="row-title">{getWorkoutLabel(w.type)}</div>
                        <div className="row-sub">
                          {gyms.length > 1 && `${gymName(gymOf(w))} · `}
                          {plural(w.exercises.length, "exercise")} ·{" "}
                          {w.exercises.reduce((n, e) => n + completedSets(e.sets).length, 0)}{" "}
                          sets
                        </div>
                      </div>
                      <div className="row-aside">{relativeDay(w.date)}</div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        {screen === "muscle" &&
          getMuscle(muscleId) &&
          (() => {
            const muscle = getMuscle(muscleId);
            const weekAgo = startOfDay(new Date());
            weekAgo.setDate(weekAgo.getDate() - 6);
            const monthAgo = startOfDay(new Date());
            monthAgo.setDate(monthAgo.getDate() - 27);
            const week = getMuscleStats(weekAgo)[muscle.id];
            const month = getMuscleStats(monthAgo)[muscle.id];
            const list = exercisesForMuscle(muscle.id, muscleExercises, getYourExercises());
            const added = muscleExercises[muscle.id] || [];
            // Ones you've done come first, most recent at the top
            const rows = list
              .map((name, i) => {
                const history = getExerciseHistory(name);
                const sets = history.flatMap((h) => completedSets(h.sets));
                const best = sets.reduce(
                  (b, st) =>
                    !b || st.weight > b.weight || (st.weight === b.weight && st.reps > b.reps)
                      ? st
                      : b,
                  null
                );
                return {
                  name,
                  i,
                  last: history[0] || null,
                  best,
                  rec: adviceFor(
                    name,
                    gymId,
                    resolveDefaults(settings, MUSCLE_TYPE_PREFIX + muscle.id, name)
                  ).rec,
                };
              })
              .sort((a, b) =>
                a.last && b.last
                  ? new Date(b.last.date) - new Date(a.last.date)
                  : a.last
                  ? -1
                  : b.last
                  ? 1
                  : a.i - b.i
              );
            return (
              <>
                <div className="page-head">
                  <div className="muscle-head">
                    <button
                      className="icon-btn"
                      onClick={() => setScreen("home")}
                      aria-label="Back to Train"
                    >
                      <ArrowLeft size={22} />
                    </button>
                    <Disc type={MUSCLE_TYPE_PREFIX + muscle.id} size={30} />
                    <div>
                      <h1 className="page-title">{muscle.name}</h1>
                      {gyms.length > 1 && <p className="page-meta">Weights at {gymName(gymId)}</p>}
                    </div>
                  </div>
                </div>

                <div className="panel stat-row">
                  <div>
                    <span className="stat-value num">
                      {week.last ? relativeDay(week.last) : "–"}
                    </span>
                    <span className="stat-label">Last trained</span>
                  </div>
                  <div>
                    <span className="stat-value num">{week.sets}</span>
                    <span className="stat-label">Sets this week</span>
                  </div>
                  <div>
                    <span className="stat-value num">{month.sessions}</span>
                    <span className="stat-label">Sessions in 4 weeks</span>
                  </div>
                </div>

                <section className="section">
                  <div className="section-head">
                    <h2 className="section-title">Exercises</h2>
                    {muscleSelection.length > 0 && (
                      <button className="btn btn-secondary btn-sm" onClick={() => setMuscleSelection([])}>
                        Clear
                      </button>
                    )}
                  </div>
                  <p className="hint" style={{ marginBottom: 10 }}>
                    Tick the ones you want to do, then start.
                  </p>
                  <div className="list">
                    {rows.map(({ name, last, best, rec }) => {
                      const on = muscleSelection.includes(name);
                      const style = rec && REC_STYLE[rec.action];
                      return (
                        <div key={name} className="row pick-row">
                          <button
                            className="pick-toggle"
                            aria-pressed={on}
                            onClick={() => toggleMuscleExercise(name)}
                          >
                            <span className={`tick tone-${muscle.tone}`} aria-hidden="true">
                              {on && <Check size={16} strokeWidth={3} />}
                            </span>
                            <span className="row-main">
                              <span className="row-title">{name}</span>
                              <span className="row-sub">
                                {last ? (
                                  <>
                                    <span className="num">{formatSets(completedSets(last.sets))}</span>
                                    {" · "}
                                    {relativeDay(last.date)}
                                  </>
                                ) : (
                                  "Not done yet"
                                )}
                              </span>
                              {(rec || best) && (
                                <span className="row-sub row-sub-quiet">
                                  {rec && (
                                    <span className={`next next-${rec.action}`}>
                                      <style.Icon size={13} aria-hidden="true" />
                                      {style.label(rec)} <span className="num">{rec.weight} kg</span>
                                    </span>
                                  )}
                                  {rec && best && " · "}
                                  {best && (
                                    <>
                                      Best <span className="num">{best.weight}×{best.reps}</span>
                                    </>
                                  )}
                                </span>
                              )}
                            </span>
                          </button>
                          {added.includes(name) && (
                            <button
                              className="icon-btn danger"
                              onClick={() => removeMuscleExercise(muscle.id, name)}
                              aria-label={`Remove ${name} from ${muscle.name}`}
                            >
                              <Trash2 size={17} />
                            </button>
                          )}
                        </div>
                      );
                    })}
                    <form
                      className="inline-add"
                      onSubmit={(e) => {
                        e.preventDefault();
                        addMuscleExercise();
                      }}
                    >
                      <input
                        className="field"
                        value={muscleDraft}
                        onChange={(e) => setMuscleDraft(e.target.value)}
                        placeholder="Add your own exercise"
                        aria-label={`New ${muscle.name} exercise`}
                      />
                      <button type="submit" className="btn btn-secondary">
                        Add
                      </button>
                    </form>
                  </div>
                </section>

                <div className="start-bar">
                  <button
                    className="btn btn-primary btn-block"
                    disabled={!muscleSelection.length}
                    onClick={() =>
                      handleWorkoutStart(
                        MUSCLE_TYPE_PREFIX + muscle.id,
                        // Keep the order they're listed in
                        rows.map((r) => r.name).filter((n) => muscleSelection.includes(n))
                      )
                    }
                  >
                    {muscleSelection.length
                      ? `Start ${muscle.name} · ${plural(muscleSelection.length, "exercise")}`
                      : "Tick exercises to start"}
                  </button>
                </div>
              </>
            );
          })()}

        {screen === "calendar" &&
          (() => {
            const { daysInMonth, startDow, wDates, cm, cy } = getCalendarData();
            const monthCount = workouts.filter((w) => {
              const d = new Date(w.date);
              return d.getMonth() === cm && d.getFullYear() === cy;
            }).length;
            return (
              <>
                <div className="page-head">
                  <div>
                    <h1 className="page-title">
                      {MONTHS[cm]} {cy !== new Date().getFullYear() ? cy : ""}
                    </h1>
                    <p className="page-meta">
                      {monthCount} {monthCount === 1 ? "workout" : "workouts"}
                    </p>
                  </div>
                  <div className="month-nav">
                    <button
                      className="icon-btn"
                      onClick={() => setMonthOffset(monthOffset - 1)}
                      aria-label="Previous month"
                    >
                      <ChevronLeft size={20} />
                    </button>
                    <button
                      className="icon-btn"
                      onClick={() => setMonthOffset(monthOffset + 1)}
                      aria-label="Next month"
                      disabled={monthOffset >= 0}
                    >
                      <ChevronRight size={20} />
                    </button>
                  </div>
                </div>
                <div className="cal-view">
                  <Segmented
                    label="Whose calendar"
                    options={["Me", "Friends"]}
                    value={calendarView}
                    onChange={setCalendarView}
                  />
                </div>
                {calendarView === "Friends" ? (
                  <FriendsCalendar
                    friends={friends}
                    signedIn={!!cloud.user}
                    workouts={workouts}
                    summarise={summariseWorkout}
                    month={cm}
                    year={cy}
                    daysInMonth={daysInMonth}
                    startDow={startDow}
                    onOpenFriends={() => setScreen("friends")}
                    Sheet={Sheet}
                  />
                ) : (
                <>
                <div className="cal">
                  <div className="cal-grid">
                    {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
                      <div key={d} className="cal-dow">
                        {d}
                      </div>
                    ))}
                    {Array.from({ length: startDow }).map((_, i) => (
                      <div key={`e${i}`} />
                    ))}
                    {Array.from({ length: daysInMonth }).map((_, i) => {
                      const day = i + 1;
                      const ds = new Date(cy, cm, day).toDateString();
                      const dw = wDates[ds] || [];
                      const isToday = ds === new Date().toDateString();
                      const tones = [...new Set(dw.map(toneOf))];
                      return (
                        <div
                          key={day}
                          className={`day${dw.length ? " has" : ""}${isToday ? " today" : ""}`}
                        >
                          {day}
                          <div className="day-dots">
                            {tones.map((t) => (
                              <span key={t} className={`dot tone-${t}`} />
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
                <div className="legend">
                  {(() => {
                    // Your days, then every other workout you did this month, by name
                    const inMonth = workouts.filter((w) => {
                      const d = new Date(w.date);
                      return d.getMonth() === cm && d.getFullYear() === cy;
                    });
                    const entries = new Map(
                      DAYS.map((d) => [`${d.name}|${d.tone}`, { name: d.name, tone: d.tone }])
                    );
                    inMonth.forEach((w) => {
                      const name = getWorkoutLabel(w.type);
                      const tone = toneOf(w.type);
                      entries.set(`${name}|${tone}`, { name, tone });
                    });
                    return [...entries.entries()].map(([key, e]) => (
                      <span key={key}>
                        <span className={`dot tone-${e.tone}`} /> {e.name}
                      </span>
                    ));
                  })()}
                </div>
                </>
                )}
              </>
            );
          })()}

        {screen === "insights" &&
          (() => {
            const { split, total } = getInsights();
            const weeks = getWeeks();
            const peak = Math.max(3, ...weeks.map((w) => w.total));
            return (
              <>
                <div className="page-head">
                  <h1 className="page-title">Stats</h1>
                </div>

                {workouts.length === 0 ? (
                  <div className="empty">
                    <h2>Nothing to chart yet</h2>
                    <p>Log a few sessions and your weekly training shows up here.</p>
                    <button className="btn btn-primary" onClick={() => setScreen("home")}>
                      Start a workout
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="panel">
                      <p className="summary">
                        <strong>{total}</strong> {total === 1 ? "workout" : "workouts"} in
                        the last 4 weeks, about{" "}
                        <strong>{(total / 4).toFixed(1)}</strong> a week.
                      </p>
                      {total > 0 && (
                        <>
                          <div className="split-bar" aria-hidden="true">
                            {split
                              .filter((s) => s.count > 0)
                              .map((s) => (
                                <span
                                  key={s.key}
                                  className={`tone-${s.tone}`}
                                  style={{ flex: s.count }}
                                />
                              ))}
                          </div>
                          <div className="legend" style={{ marginTop: 8 }}>
                            {split
                              .filter((s) => s.count > 0 || s.key !== "other")
                              .map((s) => (
                                <span key={s.key}>
                                  <span className={`dot tone-${s.tone}`} /> {s.name}{" "}
                                  {s.count}
                                </span>
                              ))}
                          </div>
                        </>
                      )}
                    </div>

                    <section className="section">
                      <div className="section-head">
                        <h2 className="section-title">Last 8 weeks</h2>
                      </div>
                      <div className="panel">
                        <div
                          className="weeks"
                          role="img"
                          aria-label={`Workouts per week: ${weeks
                            .map((w) => w.total)
                            .join(", ")}`}
                        >
                          {weeks.map((w, i) => (
                            <div key={i} className="week">
                              {w.total === 0 ? (
                                <span className="week-empty" />
                              ) : (
                                w.split
                                  .filter((s) => s.count > 0)
                                  .map((s) => (
                                    <span
                                      key={s.key}
                                      className={`week-seg tone-${s.tone}`}
                                      style={{ height: `${(s.count / peak) * 100}%` }}
                                    />
                                  ))
                              )}
                            </div>
                          ))}
                        </div>
                        <div className="week-labels">
                          {weeks.map((w, i) => (
                            <span key={i} className={i === weeks.length - 1 ? "current" : ""}>
                              {i === weeks.length - 1 ? "Now" : w.start.getDate()}
                              <br />
                              {(i === 0 ||
                                w.start.getMonth() !== weeks[i - 1].start.getMonth()) &&
                                MONTHS[w.start.getMonth()].slice(0, 3)}
                            </span>
                          ))}
                        </div>
                      </div>
                    </section>

                    {(() => {
                      const atGym = gyms.some((g) => g.id === chartGymId) ? chartGymId : gymId;
                      // Exercises done at this gym, most recent first
                      const seen = new Map();
                      workouts
                        .filter((w) => gymOf(w) === atGym)
                        .sort((a, b) => new Date(b.date) - new Date(a.date))
                        .forEach((w) =>
                          w.exercises.forEach((e) => {
                            if (completedSets(e.sets).length && !seen.has(e.name))
                              seen.set(e.name, w.date);
                          })
                        );
                      const names = [...seen.keys()];
                      const name = names.includes(chartExercise) ? chartExercise : names[0];
                      const points = name
                        ? getExerciseHistory(name, atGym)
                            .reverse()
                            .map((h) => {
                              const sets = completedSets(h.sets);
                              return {
                                date: h.date,
                                sets,
                                weight: Math.max(...sets.map((st) => st.weight || 0)),
                              };
                            })
                        : [];
                      const best = points.length ? Math.max(...points.map((pt) => pt.weight)) : 0;
                      return (
                        <section className="section">
                          <div className="section-head">
                            <h2 className="section-title">Progress</h2>
                          </div>
                          {gyms.length > 1 && (
                            <div className="filter-chips wrap" role="group" aria-label="Gym">
                              {gyms.map((g) => (
                                <button
                                  key={g.id}
                                  aria-pressed={atGym === g.id}
                                  onClick={() => setChartGymId(g.id)}
                                >
                                  {g.name}
                                </button>
                              ))}
                            </div>
                          )}
                          {names.length === 0 ? (
                            <p className="hint" style={{ marginTop: 10 }}>
                              No sessions at {gymName(atGym)} yet.
                            </p>
                          ) : (
                            <div className="panel" style={{ marginTop: 10 }}>
                              <select
                                className="field"
                                value={name}
                                onChange={(e) => setChartExercise(e.target.value)}
                                aria-label="Exercise"
                                style={{ marginBottom: 12 }}
                              >
                                {names.map((n) => (
                                  <option key={n} value={n}>
                                    {n}
                                  </option>
                                ))}
                              </select>
                              <div className="progress-summary">
                                <span>
                                  First <strong>{points[0].weight} kg</strong>
                                </span>
                                <span>
                                  Latest <strong>{points[points.length - 1].weight} kg</strong>
                                </span>
                                <span>
                                  Best <strong>{best} kg</strong>
                                </span>
                              </div>
                              <ProgressChart
                                points={points}
                                tone={getMuscle(partOf(name))?.tone || "other"}
                              />
                              <p className="hint" style={{ marginTop: 2, fontSize: 13 }}>
                                Heaviest set each session.
                                {/assist/i.test(name) && " Lower is better on assisted exercises."}
                                {points.length === 1 && " Log it again to see a line."}
                              </p>
                            </div>
                          )}
                        </section>
                      );
                    })()}

                    {(() => {
                      const ago = startOfDay(new Date());
                      ago.setDate(ago.getDate() - 6);
                      const stats = getMuscleStats(ago);
                      const top = Math.max(1, ...MUSCLES.map((m) => stats[m.id].sets));
                      return (
                        <section className="section">
                          <div className="section-head">
                            <h2 className="section-title">Sets by muscle, last 7 days</h2>
                          </div>
                          <div className="list">
                            {MUSCLES.map((m) => (
                              <button
                                key={m.id}
                                className="row muscle-bar-row"
                                onClick={() => openMuscle(m.id)}
                              >
                                <span className="muscle-bar-name">{m.name}</span>
                                <span className="muscle-bar" aria-hidden="true">
                                  <span
                                    className={`tone-${m.tone}`}
                                    style={{ width: `${(stats[m.id].sets / top) * 100}%` }}
                                  />
                                </span>
                                <span className="muscle-bar-count num">{stats[m.id].sets}</span>
                              </button>
                            ))}
                          </div>
                        </section>
                      );
                    })()}
                  </>
                )}

                <section className="section">
                  <div className="section-head">
                    <h2 className="section-title">Progression rules</h2>
                  </div>
                  <div className="panel">
                    <dl className="rules">
                      <dt>Rep range</dt>
                      <dd>
                        {REP_MIN}–{REP_MAX} reps on every working set.
                      </dd>
                      <dt>{REP_MAX}+ every set</dt>
                      <dd>
                        Go up by the weight jump ({settings.weightJump} kg, unless an exercise has
                        its own in Plans).
                      </dd>
                      <dt>
                        {REP_MIN}–{REP_MAX - 1} reps
                      </dt>
                      <dd>Same weight, add a rep where you can.</dd>
                      <dt>Later set drops</dt>
                      <dd>First set {REP_MIN}+ but a later one falls short: same weight, rest longer.</dd>
                      <dt>Under {REP_MIN} twice</dt>
                      <dd>Drop the weight a step.</dd>
                      <dt>Rest</dt>
                      <dd>2–3 minutes between sets so reps don't drop off.</dd>
                    </dl>
                  </div>
                </section>
              </>
            );
          })()}

        {screen === "history" && (
          <>
            <div className="page-head">
              <div>
                <h1 className="page-title">History</h1>
                {workouts.length > 0 && (
                  <p className="page-meta">
                    {workouts.length} {workouts.length === 1 ? "session" : "sessions"}
                  </p>
                )}
              </div>
            </div>
            {workouts.length === 0 ? (
              <div className="empty">
                <h2>No sessions yet</h2>
                <p>Finished workouts land here with every set you logged.</p>
                <button className="btn btn-primary" onClick={() => setScreen("home")}>
                  Start a workout
                </button>
              </div>
            ) : (
              workouts.map((w) => (
                <article key={w.id} className="list session">
                  <div className="session-head">
                    <Disc type={w.type} size={28} />
                    <div className="row-main">
                      <div className="row-title">{getWorkoutLabel(w.type)}</div>
                      <div className="row-sub">
                        {gyms.length > 1 && `${gymName(gymOf(w))} · `}
                        {new Date(w.date).toLocaleDateString(undefined, {
                          weekday: "short",
                          day: "numeric",
                          month: "short",
                        })}
                        {" · "}
                        {new Date(w.date).toLocaleTimeString(undefined, {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </div>
                    </div>
                    <button
                      className="icon-btn"
                      onClick={() => startEditing(w)}
                      aria-label={`Edit ${getWorkoutLabel(w.type)} workout`}
                    >
                      <Pencil size={17} />
                    </button>
                    <button
                      className="icon-btn danger"
                      onClick={() => setWorkoutToDelete(w)}
                      aria-label={`Delete ${getWorkoutLabel(w.type)} workout`}
                    >
                      <Trash2 size={18} />
                    </button>
                  </div>
                  <div className="session-lines">
                    {w.exercises.length === 0 && (
                      <p className="hint">No exercises logged.</p>
                    )}
                    {w.exercises.map((ex, i) => {
                      const done = completedSets(ex.sets);
                      return (
                        <div key={i} className="session-line">
                          <span>{ex.name}</span>
                          {done.length ? (
                            <span>{formatSets(done)}</span>
                          ) : (
                            <span style={{ color: "var(--text-3)" }}>Skipped</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </article>
              ))
            )}
          </>
        )}

        {screen === "manage" && (
          <>
            <div className="page-head">
              <h1 className="page-title">Plans</h1>
            </div>

            <div className="list account">
              {!cloud.enabled ? (
                <div className="setting-row">
                  <CloudOff size={20} className="account-icon" aria-hidden="true" />
                  <div className="row-main">
                    <div className="row-title">Saved on this device only</div>
                    <div className="row-sub">
                      Connect a Supabase project to back up and sync your workouts. See
                      SUPABASE.md.
                    </div>
                  </div>
                </div>
              ) : !cloud.ready ? (
                <div className="setting-row">
                  <Cloud size={20} className="account-icon" aria-hidden="true" />
                  <div className="row-main row-sub">Checking your account…</div>
                </div>
              ) : !cloud.user ? (
                <div className="setting-row">
                  <CloudOff size={20} className="account-icon" aria-hidden="true" />
                  <div className="row-main">
                    <div className="row-title">Back up your workouts</div>
                    <div className="row-sub">Sign in to save them to the cloud and use more than one device.</div>
                  </div>
                  <button className="btn btn-secondary btn-sm" onClick={() => setShowAuth(true)}>
                    Sign in
                  </button>
                </div>
              ) : (
                <div className="setting-row">
                  <Cloud size={20} className="account-icon" aria-hidden="true" />
                  <div className="row-main">
                    <div className="row-title">{cloud.user.email}</div>
                    <div className={`row-sub sync-${cloud.status}`} role="status">
                      {cloud.status === "offline"
                        ? `Offline · ${plural(cloud.pending, "change")} waiting to upload`
                        : cloud.status === "error"
                        ? `Couldn't sync: ${cloud.error}`
                        : cloud.status === "synced" && !cloud.pending
                        ? "Synced"
                        : "Syncing…"}
                    </div>
                  </div>
                  <button
                    className="icon-btn"
                    onClick={cloud.syncNow}
                    disabled={cloud.status === "syncing"}
                    aria-label="Sync now"
                  >
                    <RefreshCw size={18} />
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => setShowSignOut(true)}>
                    Sign out
                  </button>
                </div>
              )}
            </div>

            <div className="list section">
              <button className="row" onClick={() => setScreen("friends")}>
                <Users size={20} className="account-icon" aria-hidden="true" />
                <div className="row-main">
                  <div className="row-title">Friends</div>
                  <div className="row-sub">See each other's training days and streaks.</div>
                </div>
                <ChevronRight size={18} className="row-chevron" aria-hidden="true" />
              </button>
            </div>

            <section className="section">
              <div className="section-head">
                <h2 className="section-title">Gyms</h2>
              </div>
              <div className="list">
                {gyms.map((g) => (
                  <div key={g.id} className="row" style={{ padding: "8px 6px 8px 16px" }}>
                    <MapPin size={18} className="account-icon" aria-hidden="true" />
                    <div className="row-main">
                      <div className="row-title">{g.name}</div>
                      <div className="row-sub">{plural(gymWorkoutCount(g.id), "workout")}</div>
                    </div>
                    {settings.defaultGymId === g.id ? (
                      <span className="tag">Default</span>
                    ) : (
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => setSettings({ ...settings, defaultGymId: g.id })}
                      >
                        Make default
                      </button>
                    )}
                    <button
                      className="icon-btn"
                      onClick={() => setGymToEdit({ ...g })}
                      aria-label={`Rename ${g.name}`}
                    >
                      <Pencil size={17} />
                    </button>
                    {gyms.length > 1 && (
                      <button
                        className="icon-btn danger"
                        onClick={() => setGymToDelete(g)}
                        aria-label={`Delete ${g.name}`}
                      >
                        <Trash2 size={17} />
                      </button>
                    )}
                  </div>
                ))}
                <form
                  className="inline-add"
                  onSubmit={(e) => {
                    e.preventDefault();
                    addGym();
                  }}
                >
                  <input
                    className="field"
                    value={gymDraft}
                    onChange={(e) => setGymDraft(e.target.value)}
                    placeholder="Add a gym"
                    aria-label="New gym name"
                  />
                  <button type="submit" className="btn btn-secondary">
                    Add
                  </button>
                </form>
              </div>
              <p className="hint" style={{ marginTop: 8, fontSize: 13 }}>
                The app opens at your default gym. Each gym keeps its own weights and
                suggestions.
              </p>
            </section>

            <div className="list section">
              <div className="setting-row">
                <div className="row-main">
                  <div className="row-title">Sets per exercise</div>
                  <div className="row-sub">You can still add a set during a workout.</div>
                </div>
                <Segmented
                  label="Sets per exercise"
                  options={[2, 3]}
                  value={settings.defaultSets}
                  onChange={(n) => setSettings({ ...settings, defaultSets: n })}
                />
              </div>
              <div className="setting-row">
                <div className="row-main">
                  <div className="row-title">Weight jump</div>
                  <div className="row-sub">
                    How much to go up or down by, in kg. Exercises can have their own below.
                  </div>
                </div>
                <Segmented
                  label="Weight jump in kg"
                  options={[1, 2, 2.5, 5]}
                  value={settings.weightJump}
                  onChange={(n) => setSettings({ ...settings, weightJump: n })}
                />
              </div>
              <div className="setting-row">
                <div className="row-main">
                  <div className="row-title">Suggest from</div>
                  <div className="row-sub">
                    {settings.compareBy === "last"
                      ? "The last time you did the exercise, however many sets."
                      : "The last time you did the same number of sets, so 2-set days don't move your 3-set weight."}
                  </div>
                </div>
                <Segmented
                  label="Suggest from"
                  options={["Same sets", "Last time"]}
                  value={settings.compareBy === "last" ? "Last time" : "Same sets"}
                  onChange={(v) =>
                    changeSettings((st) => ({ ...st, compareBy: v === "Last time" ? "last" : "sets" }))
                  }
                />
              </div>
              <div className="setting-row">
                <div className="row-main">
                  <div className="row-title">Rest timer</div>
                  <div className="row-sub">
                    Counts down between sets once you log one, and buzzes when it's time to go again.
                  </div>
                </div>
                <Segmented
                  label="Rest timer"
                  options={["Off", "On"]}
                  value={settings.restTimer ? "On" : "Off"}
                  onChange={(v) => setSettings({ ...settings, restTimer: v === "On" })}
                />
              </div>
              {settings.restTimer && (
                <div className="setting-row">
                  <div className="row-main">
                    <div className="row-title">Rest time</div>
                    <div className="row-sub">You can add or take off 15 seconds while it runs.</div>
                  </div>
                  <Segmented
                    label="Rest time"
                    options={REST_OPTIONS.map(formatClock)}
                    value={formatClock(settings.restSeconds)}
                    onChange={(v) =>
                      setSettings({
                        ...settings,
                        restSeconds: REST_OPTIONS.find((n) => formatClock(n) === v),
                      })
                    }
                  />
                </div>
              )}
              <div className="setting-row">
                <div className="row-main">
                  <div className="row-title">Sunday summary</div>
                  <div className="row-sub">Sets per body part for the week, on the Train screen on Sundays.</div>
                </div>
                <Segmented
                  label="Sunday summary"
                  options={["On", "Off"]}
                  value={settings.sundaySummary === false ? "Off" : "On"}
                  onChange={(v) => setSettings({ ...settings, sundaySummary: v === "On" })}
                />
              </div>
            </div>

            {DAYS.map((day) => (
              <section key={day.id} className="section">
                <div className="section-head">
                  <h2 className="section-title" style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <Disc type={day.id} size={20} />
                    {day.name}
                  </h2>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => openPlanDefaults(day.id)}
                      aria-label={`${day.name} defaults`}
                    >
                      Defaults
                    </button>
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => setListEditor({ planId: day.id })}
                      aria-label={`Edit ${day.name} as a list`}
                    >
                      Edit as list
                    </button>
                  </div>
                </div>
                <div className="list">
                  {(exercises[day.id] || []).map((ex, i) => (
                    <div key={i} className="row" style={{ padding: "6px 6px 6px 16px" }}>
                      <div className="row-main">
                        <div>{ex}</div>
                        {describeDefaults(settings.planTargets?.[day.id]?.[ex]) && (
                          <div className="row-sub">
                            {describeDefaults(settings.planTargets?.[day.id]?.[ex])}
                          </div>
                        )}
                      </div>
                      <button
                        className="icon-btn"
                        onClick={() => openDefaults(ex, day.id)}
                        aria-label={`Defaults for ${ex}`}
                      >
                        <SlidersHorizontal size={17} />
                      </button>
                      <select
                        className={`part-select${partOf(ex) ? "" : " missing"}`}
                        value={partOf(ex)}
                        onChange={(e) => setExercisePart(ex, e.target.value)}
                        aria-label={`Body part for ${ex}`}
                      >
                        {!partOf(ex) && <option value="">Body part…</option>}
                        {partOptions}
                      </select>
                      <button
                        className="icon-btn danger"
                        onClick={() => setExerciseToDelete({ type: day.id, name: ex })}
                        aria-label={`Remove ${ex}`}
                      >
                        <Trash2 size={17} />
                      </button>
                    </div>
                  ))}
                  <form
                    className="inline-add with-part"
                    onSubmit={(e) => {
                      e.preventDefault();
                      addExerciseToList(day.id);
                    }}
                  >
                    <input
                      className="field"
                      value={addDrafts[day.id] || ""}
                      onChange={(e) => {
                        const name = e.target.value;
                        setAddDrafts({ ...addDrafts, [day.id]: name });
                        // Known exercises fill in their body part; you can still change it
                        if (isKnownExercise(name)) setAddParts({ ...addParts, [day.id]: partOf(name.trim()) });
                      }}
                      placeholder={ADD_PLACEHOLDERS[day.id]}
                      aria-label={`New ${day.name} exercise`}
                    />
                    <select
                      className={`part-select${addParts[day.id] ? "" : " missing"}`}
                      value={addParts[day.id] || ""}
                      onChange={(e) => setAddParts({ ...addParts, [day.id]: e.target.value })}
                      aria-label="Body part"
                      required
                    >
                      <option value="">Body part…</option>
                      {partOptions}
                    </select>
                    <button
                      type="submit"
                      className="btn btn-secondary"
                      disabled={!(addDrafts[day.id] || "").trim() || !addParts[day.id]}
                    >
                      Add
                    </button>
                  </form>
                </div>
              </section>
            ))}

            <section className="section" aria-label="Exercise defaults">
              <div className="section-head">
                <h2 className="section-title">Exercise defaults for every workout</h2>
              </div>
              <div className="list">
                {Object.entries(settings.exerciseDefaults || {})
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([name, d]) => (
                    <div key={name} className="row" style={{ padding: "8px 6px 8px 16px" }}>
                      <div className="row-main">
                        <div className="row-title">{name}</div>
                        <div className="row-sub">{describeDefaults(d)}</div>
                      </div>
                      <button
                        className="icon-btn"
                        onClick={() => openDefaults(name)}
                        aria-label={`Edit defaults for ${name}`}
                      >
                        <Pencil size={17} />
                      </button>
                      <button
                        className="icon-btn danger"
                        onClick={() => saveExerciseDefaults(name, {})}
                        aria-label={`Clear defaults for ${name}`}
                      >
                        <Trash2 size={17} />
                      </button>
                    </div>
                  ))}
                <button className="row row-new" onClick={() => openDefaults(null)}>
                  <span className="new-icon">
                    <Plus size={16} aria-hidden="true" />
                  </span>
                  Set defaults for an exercise
                </button>
              </div>
              <p className="hint" style={{ marginTop: 8, fontSize: 13 }}>
                Used in every workout unless that workout has its own for the exercise. Set a
                workout's own with Defaults on the workout, or the sliders on an exercise. The
                starting weight is only used until you've logged the exercise.
              </p>
            </section>

            <section className="section">
              <div className="section-head">
                <h2 className="section-title">Custom plans</h2>
              </div>
              <div className="list">
                {customPlans.map((plan, idx) => (
                  <div key={plan.id} className="row" style={{ padding: "8px 6px 8px 16px" }}>
                    <Disc type={plan.id} size={24} />
                    <div className="row-main">
                      <div className="row-title">{plan.name}</div>
                      <div className="row-sub">
                        {plural(plan.exercises.length, "exercise")}
                        {settings.planDefaults?.[plan.id]?.sets &&
                          ` · ${plural(settings.planDefaults[plan.id].sets, "set")} each`}
                      </div>
                    </div>
                    <button
                      className="icon-btn"
                      onClick={() => openPlanDefaults(plan.id)}
                      aria-label={`${plan.name} defaults`}
                    >
                      <SlidersHorizontal size={17} />
                    </button>
                    <button
                      className="icon-btn"
                      onClick={() => setListEditor({ planId: plan.id })}
                      aria-label={`Edit ${plan.name} as a list`}
                    >
                      <ListOrdered size={17} />
                    </button>
                    <button
                      className="icon-btn"
                      onClick={() => openCustomModal(idx)}
                      aria-label={`Edit ${plan.name}`}
                    >
                      <Pencil size={17} />
                    </button>
                    <button
                      className="icon-btn danger"
                      onClick={() => setPlanToDelete(plan)}
                      aria-label={`Delete ${plan.name}`}
                    >
                      <Trash2 size={17} />
                    </button>
                  </div>
                ))}
                <button className="row row-new" onClick={() => openCustomModal()}>
                  <span className="new-icon">
                    <Plus size={16} aria-hidden="true" />
                  </span>
                  New plan
                </button>
                <button className="row row-new" onClick={() => setListEditor({ planId: null })}>
                  <span className="new-icon">
                    <Upload size={15} aria-hidden="true" />
                  </span>
                  New plan from a list
                </button>
              </div>
            </section>
          </>
        )}

        {screen === "friends" && (
          <FriendsScreen
            friends={friends}
            cloud={cloud}
            onBack={() => setScreen("manage")}
            onSignIn={() => setShowAuth(true)}
            Sheet={Sheet}
            ConfirmSheet={ConfirmSheet}
          />
        )}

        {screen === "workout" &&
          activeWorkout &&
          (() => {
            // Workouts started before progression advice don't carry these yet
            const withHistory = activeWorkout.exercises.map((exercise) => {
              if (exercise.lastDate !== undefined) return exercise;
              const history = getExerciseHistory(exercise.name, gymOf(activeWorkout));
              return {
                ...exercise,
                rec: recommend(exercise.name, history, jumpFor(exercise.name, activeWorkout.type)),
                lastSets: history[0] ? completedSets(history[0].sets) : null,
                lastDate: history[0]?.date || null,
              };
            });
            let upCount = 0,
              doneCount = 0,
              setCount = 0;
            withHistory.forEach((ex) =>
              ex.sets.forEach((s, i) => {
                setCount++;
                const state = compareSet(s, ex.lastSets?.[i]);
                if (state !== "todo") doneCount++;
                if (state === "up") upCount++;
              })
            );
            return (
              <>
                <div className="workout-meta">
                  <span>
                    {new Date(activeWorkout.date).toLocaleDateString(undefined, {
                      weekday: "short",
                      day: "numeric",
                      month: "short",
                    })}
                    {", "}
                    {new Date(activeWorkout.date).toLocaleTimeString(undefined, {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                  {gyms.length > 1 && <span>{gymName(gymOf(activeWorkout))}</span>}
                  <span>
                    {doneCount} of {setCount} sets logged
                  </span>
                  {upCount > 0 && (
                    <span className="up-count">
                      Up on {upCount} {upCount === 1 ? "set" : "sets"}
                    </span>
                  )}
                  {settings.restTimer && !activeWorkout.rest && (
                    <button
                      className="btn btn-secondary btn-sm"
                      style={{ marginLeft: "auto" }}
                      onClick={() => {
                        primeSound();
                        startRest();
                      }}
                    >
                      <Timer size={15} aria-hidden="true" />
                      Rest {formatClock(settings.restSeconds)}
                    </button>
                  )}
                  <button
                    className="btn btn-secondary btn-sm"
                    style={settings.restTimer && !activeWorkout.rest ? undefined : { marginLeft: "auto" }}
                    onClick={() => openPlanDefaults(activeWorkout.type)}
                  >
                    <SlidersHorizontal size={15} aria-hidden="true" />
                    Workout defaults
                  </button>
                </div>

                {withHistory.length === 0 && (
                  <div className="empty" style={{ marginTop: 12 }}>
                    <h2>This workout is empty</h2>
                    <p>Add an exercise to start logging sets.</p>
                  </div>
                )}

                {withHistory.map((exercise, index) => {
                  const { rec, lastSets, lastDate } = exercise;
                  const style = rec && REC_STYLE[rec.action];
                  return (
                    <div key={exercise.id}>
                      <button
                        className="insert"
                        onClick={() => openExercisePicker(index)}
                        aria-label={`Insert exercise before ${exercise.name}`}
                      >
                        <Plus size={14} aria-hidden="true" />
                      </button>

                      <section className="exercise" aria-label={exercise.name}>
                        <div className="exercise-head">
                          <div className="exercise-name">
                            <h2>{exercise.name}</h2>
                            {lastDate && (
                              <p className="exercise-meta">
                                {exercise.sameSets
                                  ? `Last ${exercise.sameSets}-set session ${relativeDay(lastDate).toLowerCase()}`
                                  : `Last done ${relativeDay(lastDate).toLowerCase()}`}
                              </p>
                            )}
                          </div>
                          <button
                            className="icon-btn"
                            onClick={() => openDefaults(exercise.name, activeWorkout.type)}
                            aria-label={`Defaults for ${exercise.name}`}
                          >
                            <SlidersHorizontal size={17} />
                          </button>
                          <button
                            className="icon-btn"
                            onClick={() => moveExercise(exercise.id, -1)}
                            disabled={index === 0}
                            aria-label={`Move ${exercise.name} up`}
                          >
                            <ChevronUp size={18} />
                          </button>
                          <button
                            className="icon-btn"
                            onClick={() => moveExercise(exercise.id, 1)}
                            disabled={index === withHistory.length - 1}
                            aria-label={`Move ${exercise.name} down`}
                          >
                            <ChevronDown size={18} />
                          </button>
                          <button
                            className="icon-btn danger"
                            onClick={() => removeExercise(exercise.id)}
                            aria-label={`Remove ${exercise.name}`}
                          >
                            <X size={18} />
                          </button>
                        </div>

                        {rec ? (
                          <p className={`rec rec-${rec.action}`}>
                            <style.Icon size={15} aria-hidden="true" />
                            <span>
                              <strong>
                                {style.label(rec)} {rec.weight} kg
                              </strong>{" "}
                              · {rec.reason}
                            </span>
                          </p>
                        ) : (
                          !lastSets?.length && (
                            <p className="rec">
                              <span>
                                {gyms.length > 1
                                  ? `First time at ${gymName(gymOf(activeWorkout))}`
                                  : "First time"}
                                : pick a weight you can do for {REP_MIN}–{REP_MAX} reps.
                                {exercise.elsewhere && (
                                  <>
                                    {" "}
                                    At {exercise.elsewhere.gym}:{" "}
                                    <span className="num">{formatSets(exercise.elsewhere.sets)}</span>.
                                  </>
                                )}
                              </span>
                            </p>
                          )
                        )}

                        <div className="sets">
                          <div className="set-head" aria-hidden="true">
                            <span />
                            <span>Set</span>
                            <span>Last</span>
                            <span>kg</span>
                            <span>Reps</span>
                            <span />
                          </div>
                          {exercise.sets.map((set, idx) => {
                            const last = lastSets?.[idx];
                            const state = compareSet(set, last);
                            return (
                              <div key={idx} className="set-row">
                                <span
                                  key={state}
                                  className="plate"
                                  data-state={state}
                                  title={STATE_LABEL[state]}
                                >
                                  <span className="sr-only">{STATE_LABEL[state]}</span>
                                </span>
                                <span className="set-no">{idx + 1}</span>
                                <span className="set-last">
                                  {last ? `${last.weight}×${last.reps}` : "–"}
                                </span>
                                <input
                                  type="number"
                                  inputMode="decimal"
                                  step="0.5"
                                  className="num-input"
                                  value={set.weight || ""}
                                  placeholder="0"
                                  aria-label={`Set ${idx + 1} weight in kg`}
                                  onFocus={(e) => e.target.select()}
                                  onChange={(e) =>
                                    updateSet(exercise.id, idx, "weight", e.target.value)
                                  }
                                />
                                <input
                                  type="number"
                                  inputMode="numeric"
                                  className="num-input"
                                  value={set.reps || ""}
                                  placeholder="0"
                                  aria-label={`Set ${idx + 1} reps`}
                                  onFocus={(e) => {
                                    e.target.select();
                                    e.target.dataset.wasEmpty = set.reps ? "" : "yes";
                                    primeSound();
                                  }}
                                  onBlur={(e) => {
                                    // A set just logged starts the rest timer
                                    if (settings.restTimer && e.target.dataset.wasEmpty && set.reps > 0)
                                      startRest();
                                  }}
                                  onChange={(e) =>
                                    updateSet(exercise.id, idx, "reps", e.target.value)
                                  }
                                />
                                {exercise.sets.length > 1 ? (
                                  <button
                                    className="icon-btn danger"
                                    style={{ width: 32 }}
                                    onClick={() => removeSet(exercise.id, idx)}
                                    aria-label={`Remove set ${idx + 1}`}
                                  >
                                    <X size={16} />
                                  </button>
                                ) : (
                                  <span />
                                )}
                              </div>
                            );
                          })}
                        </div>

                        <button className="add-set" onClick={() => addSet(exercise.id)}>
                          <Plus size={16} aria-hidden="true" />
                          Add set
                        </button>
                      </section>
                    </div>
                  );
                })}

                <button className="add-exercise" onClick={() => openExercisePicker("end")}>
                  <Plus size={18} aria-hidden="true" />
                  Add exercise
                </button>

                <div className="finish-bottom" ref={bottomRef}>
                  {atBottom && (
                    <button className="btn btn-primary btn-block" onClick={() => finishWorkout()}>
                      Finish
                    </button>
                  )}
                </div>
                {/* Room so the rest bar never covers Finish */}
                {activeWorkout.rest && <div className="rest-spacer" aria-hidden="true" />}
              </>
            );
          })()}
      </main>

      {screen === "workout" && activeWorkout?.rest && (
        <RestTimer
          key={activeWorkout.rest.endsAt - activeWorkout.rest.total * 1000}
          rest={activeWorkout.rest}
          onAdjust={adjustRest}
          onSkip={stopRest}
          onDone={restOver}
        />
      )}

      {toast && (
        <div
          key={toast.key}
          className={`toast${screen === "workout" ? (activeWorkout?.rest ? " above-rest" : "") : " above-tabs"}`}
          role="status"
        >
          <span>{toast.text}</span>
          <button
            className="toast-undo"
            onClick={() => {
              toast.undo();
              setToast(null);
            }}
          >
            Undo
          </button>
        </div>
      )}

      {showAddExerciseModal && (
        <Sheet
          title="Add exercise"
          onClose={() => {
            setShowAddExerciseModal(false);
            setNewExercise(null);
          }}
        >
          <input
            type="search"
            className="field"
            value={addExerciseSearch}
            onChange={(e) => {
              setAddExerciseSearch(e.target.value);
              setNewExercise(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && addExerciseSearch.trim())
                insertExercise(filteredKnown[0] || addExerciseSearch.trim());
            }}
            placeholder="Search or type a new exercise"
            aria-label="Search exercises"
            autoFocus
          />
          <div className="filter-chips" role="group" aria-label="Filter by muscle">
            {[{ id: "all", name: "All" }, ...MUSCLES].map((m) => (
              <button
                key={m.id}
                aria-pressed={pickerMuscle === m.id}
                onClick={() => setPickerMuscle(m.id)}
              >
                {m.name}
              </button>
            ))}
          </div>
          {newExercise && (
            <div>
              <p className="chips-label">Which body part does {newExercise} work?</p>
              <div className="filter-chips wrap" role="group" aria-label={`Body part for ${newExercise}`}>
                {MUSCLES.map((m) => (
                  <button key={m.id} aria-pressed="false" onClick={() => insertExercise(newExercise, m.id)}>
                    {m.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="pick-list" style={{ marginTop: 10 }}>
            {addExerciseSearch.trim() &&
              !filteredKnown.some(
                (e) => e.toLowerCase() === addExerciseSearch.trim().toLowerCase()
              ) && (
                <button
                  className="pick pick-new"
                  onClick={() => insertExercise(addExerciseSearch.trim())}
                >
                  <Plus size={16} aria-hidden="true" />
                  Add “{addExerciseSearch.trim()}”
                </button>
              )}
            {filteredKnown.map((ex) => (
              <button key={ex} className="pick" onClick={() => insertExercise(ex)}>
                {ex}
              </button>
            ))}
            {!addExerciseSearch.trim() && filteredKnown.length === 0 && (
              <p className="hint" style={{ padding: "8px 12px" }}>
                Type an exercise name to add it.
              </p>
            )}
          </div>
        </Sheet>
      )}

      {editing && (
        <Sheet
          title={`Edit ${getWorkoutLabel(editing.type)}`}
          onClose={() => setEditing(null)}
          footer={
            <>
              <button className="btn btn-secondary" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={saveEditing}>
                Save changes
              </button>
            </>
          }
        >
          <div className="stack">
            <p className="hint">
              {new Date(editing.date).toLocaleDateString(undefined, {
                weekday: "long",
                day: "numeric",
                month: "long",
              })}
              . Sets left without reps are removed when you save.
            </p>
            {editing.exercises.map((ex, exIdx) => (
              <section key={exIdx} aria-label={`Edit ${ex.name}`}>
                <div className="row-title" style={{ marginBottom: 6 }}>
                  {ex.name}
                </div>
                {ex.sets.map((st, setIdx) => (
                  <div key={setIdx} className="edit-set">
                    <span className="set-no">{setIdx + 1}</span>
                    <input
                      type="number"
                      inputMode="decimal"
                      step="0.5"
                      className="num-input"
                      value={st.weight || ""}
                      placeholder="kg"
                      aria-label={`${ex.name} set ${setIdx + 1} weight in kg`}
                      onFocus={(e) => e.target.select()}
                      onChange={(e) =>
                        changeEditing(exIdx, (sets) =>
                          sets.map((x, i) =>
                            i === setIdx ? { ...x, weight: parseFloat(e.target.value) || 0 } : x
                          )
                        )
                      }
                    />
                    <input
                      type="number"
                      inputMode="numeric"
                      className="num-input"
                      value={st.reps || ""}
                      placeholder="reps"
                      aria-label={`${ex.name} set ${setIdx + 1} reps`}
                      onFocus={(e) => e.target.select()}
                      onChange={(e) =>
                        changeEditing(exIdx, (sets) =>
                          sets.map((x, i) =>
                            i === setIdx ? { ...x, reps: parseFloat(e.target.value) || 0 } : x
                          )
                        )
                      }
                    />
                    <button
                      className="icon-btn danger"
                      onClick={() => changeEditing(exIdx, (sets) => sets.filter((_, i) => i !== setIdx))}
                      aria-label={`Remove ${ex.name} set ${setIdx + 1}`}
                    >
                      <X size={16} />
                    </button>
                  </div>
                ))}
                <button
                  className="add-set"
                  onClick={() =>
                    changeEditing(exIdx, (sets) => {
                      const last = sets[sets.length - 1];
                      return [...sets, { weight: last?.weight || 0, reps: 0 }];
                    })
                  }
                >
                  <Plus size={16} aria-hidden="true" />
                  Add set
                </button>
              </section>
            ))}
          </div>
        </Sheet>
      )}

      {listEditor && (
        <PlanListSheet
          Sheet={Sheet}
          title={listEditor.planId ? `Edit ${getWorkoutLabel(listEditor.planId)}` : "New plan from a list"}
          askName={!listEditor.planId}
          initialText={
            listEditor.planId
              ? planToText(
                  planNamesFor(listEditor.planId),
                  settings.planTargets?.[listEditor.planId],
                  partOf
                )
              : ""
          }
          partOf={partOf}
          isKnown={isKnownExercise}
          canonical={canonicalName}
          defaultColour={nextFreeColour(customPlans.map((p) => p.colour))}
          Disc={Disc}
          onSave={savePlanList}
          onClose={() => setListEditor(null)}
        />
      )}

      {confirmDefault && activeWorkout && (
        <ConfirmSheet
          title={`Make this your ${getWorkoutLabel(activeWorkout.type)} default?`}
          body={`Next time, ${getWorkoutLabel(activeWorkout.type)} starts with these ${plural(
            workoutNames(activeWorkout).length,
            "exercise"
          )}: ${workoutNames(activeWorkout).join(", ")}. This workout carries on as it is.`}
          confirmLabel="Save as default"
          safe
          onConfirm={saveAsDefault}
          onClose={() => setConfirmDefault(false)}
        />
      )}

      {emptySetCount > 0 && (
        <ConfirmSheet
          title={`${plural(emptySetCount, "set")} not logged`}
          body={`${
            emptySetCount === 1 ? "One set has" : `${emptySetCount} sets have`
          } no reps. Finish anyway and ${
            emptySetCount === 1 ? "it's" : "they're"
          } left out, or go back and log ${emptySetCount === 1 ? "it" : "them"}.`}
          cancelLabel="Keep logging"
          confirmLabel="Finish anyway"
          onConfirm={() => finishWorkout(true)}
          onClose={() => setEmptySetCount(0)}
        />
      )}

      {showCancelModal && (
        <ConfirmSheet
          title="Discard this workout?"
          body="Nothing you've logged in this session will be saved."
          cancelLabel="Keep training"
          confirmLabel="Discard"
          onConfirm={cancelWorkout}
          onClose={() => setShowCancelModal(false)}
        />
      )}

      {showDatePicker && (
        <Sheet
          title={`Start ${getWorkoutLabel(pendingWorkoutType)}`}
          onClose={() => setShowDatePicker(false)}
          footer={
            <>
              <button className="btn btn-secondary" onClick={() => setShowDatePicker(false)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={() => startWorkout(pendingWorkoutType)}>
                Start workout
              </button>
            </>
          }
        >
          <div className="stack">
            {gyms.length > 1 && (
              <div>
                <span className="label">Gym</span>
                <div className="filter-chips wrap" role="group" aria-label="Gym" style={{ marginTop: 0 }}>
                  {gyms.map((g) => (
                    <button
                      key={g.id}
                      aria-pressed={(startGymId || gymId) === g.id}
                      onClick={() => setStartGymId(g.id)}
                    >
                      {g.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <p className="hint">Change the date and time if you're logging a past session.</p>
            <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: 10 }}>
              <div>
                <label className="label" htmlFor="start-date">
                  Date
                </label>
                <input
                  id="start-date"
                  type="date"
                  className="field"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                />
              </div>
              <div>
                <label className="label" htmlFor="start-time">
                  Time
                </label>
                <input
                  id="start-time"
                  type="time"
                  className="field"
                  value={selectedTime}
                  onChange={(e) => setSelectedTime(e.target.value)}
                />
              </div>
            </div>
          </div>
        </Sheet>
      )}

      {showCustomModal && (
        <Sheet
          title={editingCustom !== null ? "Edit plan" : "New plan"}
          onClose={closeCustomModal}
          footer={
            <>
              <button className="btn btn-secondary" onClick={closeCustomModal}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={saveCustomPlan}>
                Save plan
              </button>
            </>
          }
        >
          <div className="stack">
            <div>
              <label className="label" htmlFor="plan-name">
                Name
              </label>
              <input
                id="plan-name"
                className="field"
                value={customName}
                onChange={(e) => {
                  setCustomName(e.target.value);
                  setCustomError("");
                }}
                placeholder="Leg day"
                autoFocus
              />
            </div>
            <div>
              <span className="label">Colour</span>
              <ColourPicker value={customColour} onChange={setCustomColour} Disc={Disc} />
            </div>
            <div>
              <label className="label" htmlFor="plan-exercise">
                Exercises
              </label>
              {customExercises.length > 0 && (
                <div className="chip-list">
                  {customExercises.map((ex, i) => (
                    <div key={i} className="chip">
                      <span className="num">{i + 1}</span>
                      <span>{ex}</span>
                      <button
                        className="icon-btn danger"
                        onClick={() =>
                          setCustomExercises(customExercises.filter((_, idx) => idx !== i))
                        }
                        aria-label={`Remove ${ex}`}
                      >
                        <X size={16} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <form
                style={{ display: "flex", gap: 8 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  addCustomExercise();
                }}
              >
                <input
                  id="plan-exercise"
                  className="field"
                  value={customExerciseInput}
                  onChange={(e) => {
                    setCustomExerciseInput(e.target.value);
                    setCustomError("");
                  }}
                  placeholder="Romanian Deadlift"
                />
                <button type="submit" className="btn btn-secondary" aria-label="Add exercise to plan">
                  <Plus size={18} />
                </button>
              </form>
              {customExerciseInput.trim() && !isKnownExercise(customExerciseInput) && (
                <>
                  <p className="chips-label">New exercise. Which body part does it work?</p>
                  <div className="filter-chips wrap" role="group" aria-label="Body part">
                    {MUSCLES.map((m) => (
                      <button
                        key={m.id}
                        aria-pressed={customPart === m.id}
                        onClick={() => setCustomPart(m.id)}
                      >
                        {m.name}
                      </button>
                    ))}
                  </div>
                </>
              )}
              {customError && <p className="field-error">{customError}</p>}
            </div>
          </div>
        </Sheet>
      )}

      {exerciseToDelete && (
        <ConfirmSheet
          title="Remove exercise?"
          body={`“${exerciseToDelete.name}” comes off your ${getWorkoutLabel(
            exerciseToDelete.type
          )} day. Past workouts keep it.`}
          confirmLabel="Remove"
          onConfirm={() => deleteExercise(exerciseToDelete.type, exerciseToDelete.name)}
          onClose={() => setExerciseToDelete(null)}
        />
      )}

      {planToDelete && (
        <ConfirmSheet
          title={`Delete ${planToDelete.name}?`}
          body="The plan goes, but workouts you've already logged with it stay in your history."
          confirmLabel="Delete plan"
          onConfirm={() => deleteCustomPlan(planToDelete.id)}
          onClose={() => setPlanToDelete(null)}
        />
      )}

      {showAuth && (
        <Sheet
          title={AUTH_TITLE[authMode]}
          onClose={closeAuth}
          footer={
            <>
              <button className="btn btn-secondary" onClick={closeAuth}>
                Cancel
              </button>
              <button className="btn btn-primary" type="submit" form="auth-form" disabled={authBusy}>
                {authBusy ? "One sec…" : authMode === "reset" ? "Send link" : AUTH_TITLE[authMode]}
              </button>
            </>
          }
        >
          <form id="auth-form" className="stack" onSubmit={submitAuth}>
            <p className="hint">
              {authMode === "signin"
                ? "Your workouts, plans and settings sync to your account."
                : authMode === "reset"
                ? "We'll email you a link. Open it on this device to choose a new password."
                : "Workouts already on this device upload to the new account."}
            </p>
            <div>
              <label className="label" htmlFor="auth-email">
                Email
              </label>
              <input
                id="auth-email"
                type="email"
                autoComplete="email"
                className="field"
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                autoFocus
              />
              {authMode === "reset" && authMessage?.error && (
                <p className="field-error">{authMessage.error}</p>
              )}
              {authMode === "reset" && authMessage?.notice && (
                <p className="field-note">{authMessage.notice}</p>
              )}
            </div>
            {authMode !== "reset" && (
              <div>
                <label className="label" htmlFor="auth-password">
                  Password
                </label>
                <input
                  id="auth-password"
                  type="password"
                  autoComplete={authMode === "signin" ? "current-password" : "new-password"}
                  minLength={6}
                  className="field"
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                />
                {authMessage?.error && <p className="field-error">{authMessage.error}</p>}
                {authMessage?.notice && <p className="field-note">{authMessage.notice}</p>}
              </div>
            )}
            {authMode === "signin" && (
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setAuthMode("reset");
                  setAuthMessage(null);
                }}
              >
                Forgot password?
              </button>
            )}
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setAuthMode(authMode === "signin" ? "signup" : "signin");
                setAuthMessage(null);
              }}
            >
              {authMode === "signin" ? "New here? Create an account" : "Already have an account? Sign in"}
            </button>
          </form>
        </Sheet>
      )}

      {cloud.recovering && (
        <Sheet
          title="Set a new password"
          onClose={cloud.cancelRecovery}
          footer={
            <>
              <button className="btn btn-secondary" onClick={cloud.cancelRecovery}>
                Not now
              </button>
              <button className="btn btn-primary" type="submit" form="new-password-form" disabled={authBusy}>
                {authBusy ? "One sec…" : "Save password"}
              </button>
            </>
          }
        >
          <form id="new-password-form" className="stack" onSubmit={submitNewPassword}>
            <p className="hint">You're signed in from the reset link. Choose a new password for next time.</p>
            <div>
              <label className="label" htmlFor="new-password">
                New password
              </label>
              <input
                id="new-password"
                type="password"
                autoComplete="new-password"
                minLength={6}
                className="field"
                value={newPassword}
                onChange={(e) => {
                  setNewPasswordDraft(e.target.value);
                  setNewPasswordError("");
                }}
                autoFocus
              />
              {newPasswordError && <p className="field-error">{newPasswordError}</p>}
            </div>
          </form>
        </Sheet>
      )}

      {showSignOut && (
        <ConfirmSheet
          title="Sign out?"
          body={
            cloud.pending
              ? `${cloud.pending === 1 ? "1 change hasn't" : `${cloud.pending} changes haven't`} uploaded yet and will be lost. Workouts already synced stay in your account.`
              : "Your workouts stay in your account. This device's copy is cleared until you sign in again."
          }
          confirmLabel="Sign out"
          onConfirm={() => {
            setShowSignOut(false);
            cloud.signOut();
          }}
          onClose={() => setShowSignOut(false)}
        />
      )}

      {showGymPicker && (
        <Sheet title="Which gym?" onClose={() => setShowGymPicker(false)}>
          <div className="pick-list">
            {gyms.map((g) => (
              <button
                key={g.id}
                className="pick"
                aria-pressed={g.id === gymId}
                onClick={() => {
                  setCurrentGymId(g.id);
                  setShowGymPicker(false);
                }}
              >
                {g.id === gymId ? <Check size={16} aria-hidden="true" /> : <MapPin size={16} aria-hidden="true" />}
                {g.name}
                {g.id === settings.defaultGymId && <span className="tag" style={{ marginLeft: "auto" }}>Default</span>}
              </button>
            ))}
          </div>
          <form
            className="inline-add"
            style={{ padding: "12px 0 0" }}
            onSubmit={(e) => {
              e.preventDefault();
              const gym = addGym();
              if (gym) {
                setCurrentGymId(gym.id);
                setShowGymPicker(false);
              }
            }}
          >
            <input
              className="field"
              value={gymDraft}
              onChange={(e) => setGymDraft(e.target.value)}
              placeholder="Add a gym"
              aria-label="New gym name"
            />
            <button type="submit" className="btn btn-secondary">
              Add
            </button>
          </form>
          <p className="hint" style={{ marginTop: 10, fontSize: 13 }}>
            Next time the app opens at your default gym. Change it in Plans.
          </p>
        </Sheet>
      )}

      {defaultsEditor &&
        (() => {
          const d = defaultsEditor;
          const set = (change) => setDefaultsEditor({ ...d, ...change, error: "" });
          const inWorkout = d.scope !== "all";
          // What applies if a field is left blank
          const fallback = resolveDefaults(
            withDefaults(settings, d.name, d.scope, {}),
            d.type,
            d.name
          );
          return (
            <Sheet
              title={d.fixedName ? d.name : "Exercise defaults"}
              onClose={closeDefaults}
              footer={
                <>
                  <button className="btn btn-secondary" onClick={closeDefaults}>
                    Cancel
                  </button>
                  <button className="btn btn-primary" type="submit" form="defaults-form">
                    Save
                  </button>
                </>
              }
            >
              <form
                id="defaults-form"
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = d.fixedName ? d.name : canonicalName(d.name);
                  if (!name) return set({ error: "Pick an exercise." });
                  const read = readDefaults(d);
                  if (read.error) return setDefaultsEditor({ ...d, error: read.error });
                  saveExerciseDefaults(name, read, d.scope);
                  closeDefaults();
                }}
              >
                {d.type && (
                  <div>
                    <span className="label">Applies to</span>
                    <div className="segmented-wrap">
                      <Segmented
                        label="Applies to"
                        options={[getWorkoutLabel(d.type), "All workouts"]}
                        value={inWorkout ? getWorkoutLabel(d.type) : "All workouts"}
                        onChange={(v) => {
                          const scope = v === "All workouts" ? "all" : d.type;
                          set({ scope, ...defaultsFields(storedDefaults(settings, d.name, scope)) });
                        }}
                      />
                    </div>
                    <p className="hint" style={{ marginTop: 6, fontSize: 13 }}>
                      {inWorkout
                        ? `Only when you do ${d.name} in ${getWorkoutLabel(d.type)}.`
                        : `Every workout with ${d.name}, unless a workout has its own.`}
                    </p>
                  </div>
                )}
                {!d.fixedName && (
                  <div>
                    <label className="label" htmlFor="defaults-name">
                      Exercise
                    </label>
                    <input
                      id="defaults-name"
                      className="field"
                      list="defaults-known"
                      value={d.name}
                      onChange={(e) => set({ name: e.target.value })}
                      placeholder="Bench Press"
                      autoFocus
                    />
                    <datalist id="defaults-known">
                      {getAllKnownExercises().map((n) => (
                        <option key={n} value={n} />
                      ))}
                    </datalist>
                  </div>
                )}
                <div>
                  <label className="label" htmlFor="defaults-sets">
                    Sets
                  </label>
                  <input
                    id="defaults-sets"
                    className="field num"
                    type="number"
                    inputMode="numeric"
                    min="1"
                    max="10"
                    value={d.sets}
                    placeholder={`${fallback.sets} if blank`}
                    onChange={(e) => set({ sets: e.target.value })}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="defaults-weight">
                    Starting weight (kg)
                  </label>
                  <input
                    id="defaults-weight"
                    className="field num"
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min="0"
                    value={d.weight}
                    placeholder={
                      fallback.weight != null ? `${fallback.weight} if blank` : "Blank to pick it on the day"
                    }
                    onChange={(e) => set({ weight: e.target.value })}
                  />
                </div>
                {jumpField(d.jump, (jump) => set({ jump }), "defaults-jump", fallback.jump)}
                <p className="hint" style={{ fontSize: 13 }}>
                  Once you've logged it, the app suggests the weight from last time, going up
                  or down by the jump.
                </p>
                {d.error && (
                  <p className="field-error" role="alert">
                    {d.error}
                  </p>
                )}
              </form>
            </Sheet>
          );
        })()}

      {planEditor &&
        (() => {
          const d = planEditor;
          const label = getWorkoutLabel(d.type);
          const set = (change) => setPlanEditor({ ...d, ...change, error: "" });
          const close = () => setPlanEditor(null);
          const names = planExerciseNames(d.type);
          return (
            <Sheet
              title={`${label} defaults`}
              onClose={close}
              footer={
                <>
                  <button className="btn btn-secondary" onClick={close}>
                    Cancel
                  </button>
                  <button className="btn btn-primary" type="submit" form="plan-defaults-form">
                    Save
                  </button>
                </>
              }
            >
              <form
                id="plan-defaults-form"
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  const read = readDefaults({ sets: d.sets, jump: d.jump });
                  if (read.error) return setPlanEditor({ ...d, error: read.error });
                  savePlanDefaults(d.type, { sets: read.sets, jump: read.jump });
                  close();
                }}
              >
                <p className="hint" style={{ fontSize: 13 }}>
                  Every time you start {label}. Exercises set on their own below keep theirs.
                </p>
                <div>
                  <label className="label" htmlFor="plan-defaults-sets">
                    Sets per exercise
                  </label>
                  <input
                    id="plan-defaults-sets"
                    className="field num"
                    type="number"
                    inputMode="numeric"
                    min="1"
                    max="10"
                    value={d.sets}
                    placeholder={`${settings.defaultSets} if blank`}
                    onChange={(e) => set({ sets: e.target.value })}
                  />
                </div>
                {jumpField(d.jump, (jump) => set({ jump }), "plan-defaults-jump", settings.weightJump)}
                {d.error && (
                  <p className="field-error" role="alert">
                    {d.error}
                  </p>
                )}
                {names.length > 0 && (
                  <div>
                    <span className="label">Exercises in {label}</span>
                    <div className="list">
                      {names.map((n) => {
                        const own = describeDefaults(settings.planTargets?.[d.type]?.[n]);
                        return (
                          <button
                            key={n}
                            type="button"
                            className="row"
                            style={{ width: "100%", textAlign: "left", padding: "8px 12px 8px 16px" }}
                            onClick={() => {
                              setPlanEditor(null);
                              openDefaults(n, d.type, d);
                            }}
                            aria-label={`Defaults for ${n} in ${label}`}
                          >
                            <div className="row-main">
                              <div className="row-title">{n}</div>
                              <div className="row-sub">{own || "Uses the workout's defaults"}</div>
                            </div>
                            <ChevronRight size={17} aria-hidden="true" />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </form>
            </Sheet>
          );
        })()}

      {gymToEdit && (
        <Sheet
          title="Rename gym"
          onClose={() => setGymToEdit(null)}
          footer={
            <>
              <button className="btn btn-secondary" onClick={() => setGymToEdit(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" type="submit" form="gym-form">
                Save
              </button>
            </>
          }
        >
          <form
            id="gym-form"
            onSubmit={(e) => {
              e.preventDefault();
              renameGym();
            }}
          >
            <label className="label" htmlFor="gym-name">
              Name
            </label>
            <input
              id="gym-name"
              className="field"
              value={gymToEdit.name}
              onChange={(e) => setGymToEdit({ ...gymToEdit, name: e.target.value })}
              autoFocus
            />
          </form>
        </Sheet>
      )}

      {gymToDelete &&
        (gymWorkoutCount(gymToDelete.id) > 0 ? (
          <Sheet title={`Can't delete ${gymToDelete.name}`} onClose={() => setGymToDelete(null)}>
            <p className="hint">
              {plural(gymWorkoutCount(gymToDelete.id), "workout")} were logged there, and
              they need it for their weights. You can rename it instead.
            </p>
          </Sheet>
        ) : (
          <ConfirmSheet
            title={`Delete ${gymToDelete.name}?`}
            body="No workouts were logged there, so nothing else changes."
            confirmLabel="Delete gym"
            onConfirm={() => deleteGym(gymToDelete.id)}
            onClose={() => setGymToDelete(null)}
          />
        ))}

      {workoutToDelete && (
        <ConfirmSheet
          title="Delete this workout?"
          body={`${getWorkoutLabel(workoutToDelete.type)} on ${new Date(
            workoutToDelete.date
          ).toLocaleDateString(undefined, {
            weekday: "long",
            day: "numeric",
            month: "long",
          })} will be removed for good.`}
          confirmLabel="Delete"
          onConfirm={() => deleteWorkout(workoutToDelete.id)}
          onClose={() => setWorkoutToDelete(null)}
        />
      )}
    </div>
    </ToneContext.Provider>
  );
}
