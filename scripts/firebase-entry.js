export { initializeApp } from 'firebase/app';
export {
  initializeAuth, indexedDBLocalPersistence, onAuthStateChanged, signInWithEmailAndPassword,
} from 'firebase/auth';
export {
  getFirestore, collection, addDoc, updateDoc, deleteDoc, doc, query, orderBy,
  onSnapshot, Timestamp, serverTimestamp,
} from 'firebase/firestore';
