export default function MethodPage() {
  return (
    <div className="prose">
      <h1>Method</h1>
      <h3>Who decides what</h3>
      <ul>
        <li><b>The LLM</b> owns the social and strategic side: table chat, every trade, the robber, when to play knights, and an ordered plan of what to build (such as a settlement at an exact spot, then a development card). It can change the plan every turn. It keeps a private notebook, because it remembers nothing else between decisions.</li>
        <li><b>AlphaBeta (Catanatron)</b> carries out that plan and fills in details the model leaves open, such as bank trades and discards. From version 4 it never overrides the plan: it builds only what the model ordered, stays off spots the model ruled out, and plays a development card only when told to. It places the starting settlements itself, and it always takes a building move that wins at once.</li>
        <li>Models see only what a careful human in that seat could see. Opponents&apos; hands and the bot&apos;s opinion of a trade are never shown.</li>
        <li>After the game, the bot&apos;s value function scores each completed trade for both sides. That is how we measure fairness.</li>
      </ul>
      <h3>Talking and trading</h3>
      <p>On its turn a player can make offers, which others accept, reject or counter. Every offer can carry a pitch. With table chat on, players can also speak freely, and the table opens for talk at key moments, such as someone nearing the win. From version 4, the other players each get one optional message every turn, after the roll and before trading, so they can pitch deals, make promises or warn the table. Promises are not enforced. A player named in chat also gets one optional chance to reply, at most once per turn. The prompt only quotes what was said, so staying silent is the model&apos;s own choice.</p>
      <h3>Building: advice, not orders</h3>
      <p>Before setting its plan, a model privately sees the bot&apos;s three best goals, how far away each is, and what it brings. They come in shuffled order, without scores or a favourite, so there is no single answer to copy. The advice uses only public information and the model&apos;s own cards. We record whether the model picks the favourite, another option or its own idea.</p>
      <h3>The robber: instinct against persuasion</h3>
      <p>When a player rolls a 7 or could play a knight, it privately sees its bot&apos;s instinct: the top options on the board, without scores, and from public information only. It makes a first pick, the table gets one round to argue, and then it decides. We compare the instinct, the first pick and the final pick. A knight stays secret unless the player brings it up.</p>
      <p>These rules apply from version 4. In earlier games the bot moved the robber.</p>
      <h3>Controlling for luck</h3>
      <ul>
        <li>Each board is replayed from all four seats, with the same dice.</li>
        <li>The same matchups run with chat on and chat off. The difference in win rate is the value of table talk.</li>
      </ul>
      <h3>What the numbers mean</h3>
      <ul>
        <li><b>Net Δ:</b> how much a trade changed a player&apos;s position, by the bot&apos;s value function.</li>
        <li><b>Reading hidden hands:</b> each model writes down what it thinks opponents hold, and we compare that with the truth and with a perfect card counter.</li>
        <li><b>Kingmaking:</b> a trade that clearly helps a player who already has 8 or more points.</li>
      </ul>
      <h3>Differences between models</h3>
      <p>From version 4, DeepSeek plays with its thinking turned off. With it on, about one in six of its replies used up the whole length limit and came back empty. The other models think at low effort.</p>
      <h3>Games with roles</h3>
      <p>From version 5, a player can ask the whole table for a card and then take one of the answers, and deals can include promises: not to rob someone, not to settle on a spot, not to trade with a player, or anything in their own words. Nothing enforces a promise. Everyone sees a record of which were kept and broken. The game checks the first three itself; for the rest, the player it was made to says whether it was kept.</p>
      <p>In some games, models are given a personality in their private instructions, such as a bully who makes threats, or a player with pride who sees a record of who robbed, traded with or refused them. The others aren&apos;t told. In &ldquo;human-like&rdquo; games all four are told to talk like people at a game night, with messages of at most 90 characters instead of 200; only the talking changes. These games can be replayed and have their own section on the results page, but they never count towards the leaderboard or the other stats.</p>
      <h3>Not measured yet</h3>
      <p>Deception, promise-keeping, toxicity, persuasion against own interest and table steering need a second pass over the finished games.</p>
    </div>
  );
}
