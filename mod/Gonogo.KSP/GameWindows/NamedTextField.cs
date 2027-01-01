using System;
using System.Reflection;
using UnityEngine.Events;

namespace Gonogo.KSP.GameWindows
{
    /// <summary>
    /// Typing into a text box through the names of its text and its end-of-edit
    /// event, both properties. TextMeshPro's box is not referenced at all, and
    /// the event of Unity's own box changed type after KSP 1.12.5. A box that
    /// lacks either is refused before anything is written, since a press that
    /// reports success must be one the game heard.
    /// </summary>
    internal static class NamedTextField
    {
        internal const string Refusal = "typing into this box does not work on this version of the game";

        private const BindingFlags Public = BindingFlags.Instance | BindingFlags.Public;

        internal static bool Fits(Type box) => Text(box) != null && EndEdit(box) != null;

        /// <summary>The refusal, or null when the text was set and the game told.</summary>
        internal static string? Type(object box, string value)
        {
            var text = Text(box.GetType());
            if (text == null || !(EndEdit(box.GetType())?.GetValue(box) is UnityEvent<string> ended)) return Refusal;
            text.SetValue(box, value, null);
            // The box may have shortened or filtered what it was given, and the game is told what it kept.
            ended.Invoke(text.GetValue(box, null) as string ?? "");
            return null;
        }

        private static PropertyInfo? Text(Type box)
        {
            var p = box.GetProperty("text", Public);
            return p != null && p.PropertyType == typeof(string) && p.CanWrite ? p : null;
        }

        private static PropertyInfo? EndEdit(Type box)
        {
            var p = box.GetProperty("onEndEdit", Public);
            return p != null && typeof(UnityEvent<string>).IsAssignableFrom(p.PropertyType) ? p : null;
        }
    }
}
