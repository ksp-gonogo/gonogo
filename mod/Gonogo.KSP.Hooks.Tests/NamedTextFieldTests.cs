using Gonogo.KSP.GameWindows;
using UnityEngine.Events;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>Typing into a text box reached by name, as TextMeshPro's is.</summary>
    public class NamedTextFieldTests
    {
        /* The game's is a subclass too: this Unity's UnityEvent<T> is abstract. */
        private sealed class Ended : UnityEvent<string>
        {
        }

        private sealed class Box
        {
            private readonly Ended _ended = new Ended();

            public string text { get; set; } = "old";

            public Ended onEndEdit => _ended;
        }

        private sealed class ShortBox
        {
            private string _text = "old";

            public string text
            {
                get => _text;
                set => _text = value.Length > 3 ? value.Substring(0, 3) : value;
            }

            public Ended onEndEdit { get; } = new Ended();
        }

        private sealed class NoEvent
        {
            public string text { get; set; } = "old";
        }

        private sealed class NoText
        {
            public Ended onEndEdit { get; } = new Ended();
        }

        [Fact]
        public void TheGameHearsWhatWasTyped()
        {
            var box = new Box();
            string? heard = null;
            box.onEndEdit.AddListener(s => heard = s);

            Assert.Null(NamedTextField.Type(box, "new"));
            Assert.Equal("new", box.text);
            Assert.Equal("new", heard);
        }

        [Fact]
        public void TheGameHearsWhatTheBoxKept()
        {
            var box = new ShortBox();
            string? heard = null;
            box.onEndEdit.AddListener(s => heard = s);

            Assert.Null(NamedTextField.Type(box, "longer"));
            Assert.Equal("lon", heard);
        }

        [Fact]
        public void ABoxTheGameCannotBeToldAboutIsRefusedAndLeftAlone()
        {
            var box = new NoEvent();

            Assert.Equal(NamedTextField.Refusal, NamedTextField.Type(box, "new"));
            Assert.Equal("old", box.text);
        }

        [Fact]
        public void ABoxWithNoTextIsRefused() =>
            Assert.Equal(NamedTextField.Refusal, NamedTextField.Type(new NoText(), "new"));

        /* The lookups against the TextMeshPro the installed game ships. */
        [Fact]
        public void TheGamesOwnTextBoxHasBoth() =>
            Assert.True(NamedTextField.Fits(typeof(TMPro.TMP_InputField)));

        [Fact]
        public void UnitysOwnTextBoxHasBoth() =>
            Assert.True(NamedTextField.Fits(typeof(UnityEngine.UI.InputField)));
    }
}
