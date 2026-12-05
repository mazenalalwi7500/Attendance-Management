// js/firebase-config.js
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// 🔴 إعدادات الربط (Firebase Config)
// يُرجى وضع الإعدادات الخاصة بمشروعك هنا بعد إنشاء المشروع في Firebase Console
const firebaseConfig = {
    apiKey: "AIzaSyD849gLnRKuhrin2qFP3Z_ka-j4ymW34vk",
    authDomain: "prism-trust.firebaseapp.com",
    projectId: "prism-trust",
    storageBucket: "prism-trust.firebasestorage.app",
    messagingSenderId: "501647061504",
    appId: "1:501647061504:web:7f7abb9b9bfbf9dc1e1ee5",
    measurementId: "G-040595R2KN"
};

// 1. التطبيق الأساسي (للمدير - HR)
const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

// 2. تطبيق ثانوي (لمنع تسجيل خروج المدير عند إنشاء حسابات للموظفين)
const secondaryApp = initializeApp(firebaseConfig, "SecondaryApp");
export const secondaryAuth = getAuth(secondaryApp);
