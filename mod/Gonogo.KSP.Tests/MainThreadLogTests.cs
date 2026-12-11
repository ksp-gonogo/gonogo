using System.Collections.Generic;
using System.Threading;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class MainThreadLogTests
    {
        private readonly List<(int Level, string Text, int Thread)> _written = new List<(int, string, int)>();

        private MainThreadLog<int> Make(int capacity = 100)
        {
            return new MainThreadLog<int>(
                (level, text) => _written.Add((level, text, Thread.CurrentThread.ManagedThreadId)),
                dropped => (9, dropped + " dropped"),
                capacity);
        }

        private static void OnOtherThread(System.Action write)
        {
            var thread = new Thread(() => write());
            thread.Start();
            thread.Join();
        }

        [Fact]
        public void A_line_written_off_the_main_thread_reaches_the_sink_only_when_the_main_thread_drains()
        {
            var log = Make();
            log.BindMainThread();
            int main = Thread.CurrentThread.ManagedThreadId;

            OnOtherThread(() => log.Write(1, "from the courier"));

            Assert.Empty(_written);
            Assert.Equal(1, log.Pending);

            OnOtherThread(() => log.Drain());
            Assert.Empty(_written);

            log.Drain();

            Assert.Equal(new[] { (1, "from the courier", main) }, _written);
            Assert.Equal(0, log.Pending);
        }

        [Fact]
        public void A_line_written_on_the_main_thread_is_written_at_once_after_what_was_queued()
        {
            var log = Make();
            log.BindMainThread();

            OnOtherThread(() =>
            {
                log.Write(1, "first");
                log.Write(1, "second");
            });
            log.Write(2, "third");

            Assert.Equal(new[] { "first", "second", "third" }, _written.ConvertAll(w => w.Text));
        }

        [Fact]
        public void A_flood_keeps_the_newest_lines_and_reports_how_many_were_dropped_once()
        {
            var log = Make(capacity: 3);
            log.BindMainThread();

            OnOtherThread(() =>
            {
                for (int i = 1; i <= 7; i++)
                {
                    log.Write(1, "line " + i);
                }
            });
            log.Drain();

            Assert.Equal(new[] { "4 dropped", "line 5", "line 6", "line 7" }, _written.ConvertAll(w => w.Text));
            Assert.Equal(9, _written[0].Level);

            _written.Clear();
            log.Drain();
            Assert.Empty(_written);
        }

        [Fact]
        public void With_no_main_thread_bound_every_line_is_written_at_once()
        {
            var log = Make();

            OnOtherThread(() => log.Write(1, "before startup"));

            Assert.Single(_written);
        }

        [Fact]
        public void A_line_written_from_inside_the_sink_during_a_drain_is_not_lost()
        {
            MainThreadLog<int>? log = null;
            var texts = new List<string>();
            log = new MainThreadLog<int>(
                (level, text) =>
                {
                    texts.Add(text);
                    if (text == "queued")
                    {
                        log!.Write(1, "echo");
                    }
                },
                dropped => (9, dropped + " dropped"),
                10);
            log.BindMainThread();

            OnOtherThread(() => log.Write(1, "queued"));
            log.Drain();

            Assert.Equal(new[] { "queued", "echo" }, texts);
        }
    }
}
