/**
 * The words a student's feedback is put in - on their feedback card after a
 * test (screens/student/FeedbackCard.jsx) and the teacher's Feedback view
 * (screens/admin/FeedbackView.jsx). The server checks the same values and the
 * same comment length (src/domain/feedback.js).
 */
export const STAR_WORDS = { 1: 'Poor', 2: 'Fair', 3: 'Good', 4: 'Very good', 5: 'Excellent' };
export const DIFFICULTY_WORDS = { easy: 'Too easy', right: 'About right', hard: 'Too hard' };
export const MAX_FEEDBACK_COMMENT = 500;
export const starsWord = (stars) => `${stars} star${stars === 1 ? '' : 's'}`;
