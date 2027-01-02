/* ----------------------------------------------------------------
Copyright (c) 2011 Matt Johnson

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
---------------------------------------------------------------- */
//
// source from:
//  https://github.com/satchamo/Crossword-Generator/crossword.js
//
// modified by gsyan 2021.11.15
// enhanced for Chinese/English mixed lengths, responsive aspect ratio,
// heuristic scoring, and best-effort placement
//

/*
新版多了兩個預設開啟的防呆機制，整合時有兩個細節要留意一下：
   stripPunctuation: true 與 crossword.parts[index][n] 的索引對應
新版預設會自動清除語詞中的空白與中英文標點。
如果題庫同時有自訂 crossword.parts（指定每個字要顯示的筆畫），且原語詞裡剛好夾帶了標點或空白，清掉後字數變少，
會讓 ShowGrid 裡的 n = c - startPos['col'] 索引往前偏移。
若不希望動到原字串長度，建構時傳入 { stripPunctuation: false } 即可。
allowPartial: true 與外部 wordsStartPosition 的關聯
ShowGrid 只會針對有排進 grid 的格子去查 wordsStartPosition[index]，
所以 ShowGrid 本身不會出錯；但要確認外部建立 wordsStartPosition 或 crossword.checkStageClear() 時，
有沒有假設「所有題庫單字都一定在畫面上」。
如果暫時想維持舊版「只要有詞排不進去就回傳 null」的行為，傳入 { allowPartial: false } 就能完全比照舊版。

*/

// Each cell on the crossword grid is null or one of these
function CrosswordCell(letter){
    this.char = letter; // the actual letter for the cell on the crossword
    // If a word hits this cell going in the "across" direction, this will be a CrosswordCellNode
    this.across = null;
    // If a word hits this cell going in the "down" direction, this will be a CrosswordCellNode
    this.down = null;
}

// You can tell if the Node is the start of a word (which is needed if you want to number the cells)
// and what word and clue it corresponds to (using the index)
function CrosswordCellNode(is_start_of_word, index, char_index){
    this.is_start_of_word = is_start_of_word;
    this.index = index; // use to map this node to its word or clue
    this.char_index = char_index; // char index number to the word (added by gsyan)
}

function WordElement(word, index, score){
    this.word = word; // the cleaned word used on the grid
    this.index = index; // use to map this node to its word or clue
    this.score = score || 0; // composite priority score (connectivity + length)
}

/**
 * CrosswordGenerator
 * @param {Array<string>} words_in - List of words/phrases
 * @param {Array<string>} clues_in - List of clues matching words_in
 * @param {Object} [options] - Optional configuration:
 *   - targetAspectRatio {number}: desired cols/rows ratio (e.g. 1.3 for desktop/tablet landscape, 0.7 for mobile portrait; default 1.0)
 *   - maxRows {number|null}: soft/hard maximum rows for limited screen space (default null = unlimited up to GRID_ROWS)
 *   - maxCols {number|null}: soft/hard maximum cols for limited screen space (default null = unlimited up to GRID_COLS)
 *   - allowPartial {boolean}: if true, returns best-effort grid even if some words cannot fit (default true)
 *   - stripPunctuation {boolean}: remove spaces and common punctuation before placing (default true)
 */
function CrosswordGenerator(words_in, clues_in, options){
    options = options || {};

    var targetAspectRatio = (typeof options.targetAspectRatio === "number" && options.targetAspectRatio > 0)
        ? options.targetAspectRatio : 1.0;
    var allowPartial = (typeof options.allowPartial === "boolean") ? options.allowPartial : true;
    var stripPunctuation = (typeof options.stripPunctuation === "boolean") ? options.stripPunctuation : true;

    // Clean word helper: strips whitespace and common Chinese/English punctuation
    var cleanWord = function(str){
        if(typeof str !== "string") return "";
        if(!stripPunctuation) return str;
        return str.replace(/[\s\u3000,，、。．.!！?？;；:：'"「」『』()（）\[\]【】\-—_]/g, "");
    };

    // Normalize character for case-insensitive matching (affects English, keeps Chinese as-is)
    var normChar = function(ch){
        return ch.toUpperCase();
    };

    // constructor validation
    if(!words_in || words_in.length < 2) throw "A crossword must have at least 2 words";
    if(!clues_in || words_in.length != clues_in.length) throw "The number of words must equal the number of clues";

    // Build cleaned word list and find longest word
    var cleaned_words = [];
    var max_word_len = 0;
    for(var i = 0; i < words_in.length; i++){
        var w = cleanWord(words_in[i]);
        cleaned_words.push(w);
        if(w.length > max_word_len) max_word_len = w.length;
    }

    // Dynamic grid size (at least 50x50, expands if very long phrases are given)
    var GRID_ROWS = Math.max(50, max_word_len * 2 + 10);
    var GRID_COLS = Math.max(50, max_word_len * 2 + 10);

    // Respect maxRows / maxCols, ensuring at least one dimension can fit the longest word
    var maxRows = (typeof options.maxRows === "number" && options.maxRows > 0) ? Math.min(options.maxRows, GRID_ROWS) : null;
    var maxCols = (typeof options.maxCols === "number" && options.maxCols > 0) ? Math.min(options.maxCols, GRID_COLS) : null;
    if(maxRows !== null && maxCols !== null && Math.max(maxRows, maxCols) < max_word_len){
        if(targetAspectRatio >= 1.0){
            maxCols = Math.min(max_word_len, GRID_COLS);
        } else {
            maxRows = Math.min(max_word_len, GRID_ROWS);
        }
    }

    // This is an index of the positions of the char in the crossword (so we know where we can potentially place words)
    // example: {"A": [{"row": 10, "col": 5}], "天": [{"row": 12, "col": 8}]}
    var char_index = {};

    // Track occupied cells and current bounding box for fast clear(), scoring, and minimizeGrid()
    var occupied_cells = [];
    var bounds = { r_min: GRID_ROWS, r_max: -1, c_min: GRID_COLS, c_max: -1 };

    // these words are the words that can't be placed on the crossword
    var bad_words = [];

    // returns the crossword grid that best matches targetAspectRatio (or 1:1 by default)
    // optional second parameter override_ratio lets caller specify screen ratio on the fly
    this.getSquareGrid = function(max_tries, override_ratio){
        var tries = max_tries || 10;
        var prev_ratio = targetAspectRatio;
        if(typeof override_ratio === "number" && override_ratio > 0){
            targetAspectRatio = override_ratio;
        }

        var best_grid = null;
        var best_bad_words = [];
        var best_placed_count = -1;
        var best_fitness = -Infinity;

        for(var i = 0; i < tries; i++){
            var a_grid = this.getGrid(1);
            if(a_grid == null) continue;

            var placed_count = word_elements.length - bad_words.length;
            var rows = a_grid.length;
            var cols = a_grid[0].length;
            var ratio = cols / rows;
            var ratio_diff = Math.abs(Math.log(ratio / targetAspectRatio));
            var area = rows * cols;
            // Higher fitness = closer to targetAspectRatio and smaller area
            var fitness = -ratio_diff * 100 - area * 0.1;

            if(placed_count > best_placed_count || (placed_count === best_placed_count && fitness > best_fitness)){
                best_grid = a_grid;
                best_bad_words = bad_words.slice();
                best_placed_count = placed_count;
                best_fitness = fitness;
            }

            // Early exit if all words placed and aspect ratio is very close to target
            if(placed_count === word_elements.length && ratio_diff < 0.08) break;
        }

        targetAspectRatio = prev_ratio;
        bad_words = best_bad_words;
        return best_grid;
    };

    // returns a generated grid, or null if it can't build one
    this.getGrid = function(max_tries){
        var tries_limit = max_tries || 1;
        var best_grid = null;
        var best_unplaced = null;
        var best_placed_count = -1;

        for(var tries = 0; tries < tries_limit; tries++){
            clear(); // always start with a fresh grid and char_index

            if(word_elements.length === 0) return null;

            // place the first word in the middle of the grid, preferring orientation matching targetAspectRatio
            var start_dir = preferredStartDirection(word_elements[0].word.length);
            var r = Math.floor(grid.length / 2);
            var c = Math.floor(grid[0].length / 2);
            var first_word = word_elements[0];
            if(start_dir == "across"){
                c -= Math.floor(first_word.word.length / 2);
            } else {
                r -= Math.floor(first_word.word.length / 2);
            }

            if(canPlaceWordAt(first_word.word, r, c, start_dir) !== false){
                placeWordAt(first_word.word, first_word.index, r, c, start_dir);
            } else {
                bad_words = [first_word];
                continue;
            }

            // start with a group containing all the words (except the first)
            // as we go, we try to place each word in the group onto the grid
            // if the word can't go on the grid, we add that word to the next group
            var groups = [];
            groups.push(word_elements.slice(1));
            var placed_count = 1;
            var word_has_been_added_to_grid = false;

            for(var g = 0; g < groups.length; g++){
                word_has_been_added_to_grid = false;
                // try to add all the words in this group to the grid
                for(var i = 0; i < groups[g].length; i++){
                    var current_word = groups[g][i];
                    var best_position = findPositionForWord(current_word.word);
                    if(!best_position){
                        // make the new group (if needed)
                        if(groups.length - 1 == g) groups.push([]);
                        // place the word in the next group
                        groups[g + 1].push(current_word);
                    } else {
                        placeWordAt(
                            current_word.word,
                            current_word.index,
                            best_position["row"],
                            best_position["col"],
                            best_position["direction"]
                        );
                        word_has_been_added_to_grid = true;
                        placed_count++;
                    }
                }
                // if we haven't made any progress, there is no point in going on to the next group
                if(!word_has_been_added_to_grid) break;
            }

            // All words placed successfully
            if(placed_count === word_elements.length){
                bad_words = [];
                return minimizeGrid();
            }

            // Record best-effort result if partial placement is allowed
            if(allowPartial && placed_count > best_placed_count){
                best_placed_count = placed_count;
                best_grid = minimizeGrid();
                best_unplaced = groups[groups.length - 1].slice();
            }
        }

        if(allowPartial && best_grid != null){
            bad_words = best_unplaced || [];
            return best_grid;
        }

        bad_words = best_unplaced || [];
        return null;
    };

    // returns the list of WordElements that can't fit on the crossword
    this.getBadWords = function(){
        return bad_words;
    };

    // get two arrays ("across" and "down") that contain objects describing the
    // topological position of the word (e.g. 1 is the first word starting from
    // the top left, going to the bottom right), the index of the word (in the
    // original input list), the clue, and the word itself
    this.getLegend = function(grid){
        var groups = {"across" : [], "down" : []};
        var position = 1;
        for(var r = 0; r < grid.length; r++){
            for(var c = 0; c < grid[r].length; c++){
                var cell = grid[r][c];
                var increment_position = false;
                // check across and down
                for(var k in groups){
                    // does a word start here? (make sure the cell isn't null, first)
                    if(cell && cell[k] && cell[k]["is_start_of_word"]){
                        var index = cell[k]["index"];
                        groups[k].push({
                            "position" : position,
                            "index" : index,
                            "clue" : clues_in[index],
                            "word" : words_in[index]
                        });
                        increment_position = true;
                    }
                }

                if(increment_position) position++;
            }
        }
        return groups;
    };

    // move the grid onto the smallest grid that will fit it using tracked bounds
    var minimizeGrid = function(){
        if(bounds.r_max < bounds.r_min || bounds.c_max < bounds.c_min) return null;

        var r_min = bounds.r_min;
        var r_max = bounds.r_max;
        var c_min = bounds.c_min;
        var c_max = bounds.c_max;

        var rows = r_max - r_min + 1;
        var cols = c_max - c_min + 1;
        var new_grid = new Array(rows);
        for(var r = 0; r < rows; r++){
            new_grid[r] = new Array(cols);
        }

        // copy the grid onto the smaller grid
        for(var r = r_min, r2 = 0; r2 < rows; r++, r2++){
            for(var c = c_min, c2 = 0; c2 < cols; c++, c2++){
                new_grid[r2][c2] = grid[r][c];
            }
        }

        return new_grid;
    };

    // helper for placeWordAt()
    var addCellToGrid = function(word, index_of_word_in_input_list, index_of_char, r, c, direction){
        var char = word.charAt(index_of_char);
        var key = normChar(char);
        if(grid[r][c] == null){
            grid[r][c] = new CrosswordCell(char);
            occupied_cells.push({"row" : r, "col" : c});

            if(r < bounds.r_min) bounds.r_min = r;
            if(r > bounds.r_max) bounds.r_max = r;
            if(c < bounds.c_min) bounds.c_min = c;
            if(c > bounds.c_max) bounds.c_max = c;

            // init the char_index for that character if needed
            if(!char_index[key]) char_index[key] = [];

            // add to index
            char_index[key].push({"row" : r, "col" : c});
        }

        var is_start_of_word = index_of_char == 0;
        grid[r][c][direction] = new CrosswordCellNode(is_start_of_word, index_of_word_in_input_list, index_of_char);
    };

    // place the word at the row and col indicated (the first char goes there)
    // the next chars go to the right (across) or below (down), depending on the direction
    var placeWordAt = function(word, index_of_word_in_input_list, row, col, direction){
        if(direction == "across"){
            for(var c = col, i = 0; c < col + word.length; c++, i++){
                addCellToGrid(word, index_of_word_in_input_list, i, row, c, direction);
            }
        } else if(direction == "down"){
            for(var r = row, i = 0; r < row + word.length; r++, i++){
                addCellToGrid(word, index_of_word_in_input_list, i, r, col, direction);
            }
        } else {
            throw "Invalid Direction";
        }
    };

    // you can only place a char where the space is blank, or when the same
    // character exists there already
    // returns false, if you can't place the char
    // 0 if you can place the char, but there is no intersection
    // 1 if you can place the char, and there is an intersection
    var canPlaceCharAt = function(char, row, col){
        // no intersection
        if(grid[row][col] == null) return 0;
        // intersection!
        if(normChar(grid[row][col]["char"]) == normChar(char)) return 1;

        return false;
    };

    // determines if you can place a word at the row, column in the direction
    var canPlaceWordAt = function(word, row, col, direction){
        // out of bounds
        if(row < 0 || row >= grid.length || col < 0 || col >= grid[row].length) return false;

        var intersections = 0;
        if(direction == "across"){
            // out of bounds (word too long)
            if(col + word.length > grid[row].length) return false;

            // check maxCols / maxRows limits if configured
            if(occupied_cells.length > 0){
                var new_c_min = Math.min(bounds.c_min, col);
                var new_c_max = Math.max(bounds.c_max, col + word.length - 1);
                if(maxCols !== null && (new_c_max - new_c_min + 1) > maxCols) return false;
                var new_r_min = Math.min(bounds.r_min, row);
                var new_r_max = Math.max(bounds.r_max, row);
                if(maxRows !== null && (new_r_max - new_r_min + 1) > maxRows) return false;
            } else if(maxCols !== null && word.length > maxCols){
                return false;
            }

            // can't have a word directly to the left
            if(col - 1 >= 0 && grid[row][col - 1] != null) return false;
            // can't have a word directly to the right
            if(col + word.length < grid[row].length && grid[row][col + word.length] != null) return false;

            // check the row above to make sure there isn't another word
            // running parallel. It is ok if there is a character above, only if
            // the character below it intersects with the current word
            for(var r = row - 1, c = col, i = 0; r >= 0 && c < col + word.length; c++, i++){
                var is_empty = grid[r][c] == null;
                var is_intersection = grid[row][c] != null && normChar(grid[row][c]["char"]) == normChar(word.charAt(i));
                if(!(is_empty || is_intersection)) return false;
            }

            // same deal as above, we just search in the row below the word
            for(var r = row + 1, c = col, i = 0; r < grid.length && c < col + word.length; c++, i++){
                var is_empty = grid[r][c] == null;
                var is_intersection = grid[row][c] != null && normChar(grid[row][c]["char"]) == normChar(word.charAt(i));
                if(!(is_empty || is_intersection)) return false;
            }

            // check to make sure we aren't overlapping a char (that doesn't match)
            // or overwriting another word in the same direction, and count intersections
            for(var c = col, i = 0; c < col + word.length; c++, i++){
                if(grid[row][c] != null && grid[row][c]["across"] != null) return false;
                var result = canPlaceCharAt(word.charAt(i), row, c);
                if(result === false) return false;
                intersections += result;
            }
        } else if(direction == "down"){
            // out of bounds
            if(row + word.length > grid.length) return false;

            // check maxRows / maxCols limits if configured
            if(occupied_cells.length > 0){
                var new_r_min = Math.min(bounds.r_min, row);
                var new_r_max = Math.max(bounds.r_max, row + word.length - 1);
                if(maxRows !== null && (new_r_max - new_r_min + 1) > maxRows) return false;
                var new_c_min = Math.min(bounds.c_min, col);
                var new_c_max = Math.max(bounds.c_max, col);
                if(maxCols !== null && (new_c_max - new_c_min + 1) > maxCols) return false;
            } else if(maxRows !== null && word.length > maxRows){
                return false;
            }

            // can't have a word directly above
            if(row - 1 >= 0 && grid[row - 1][col] != null) return false;
            // can't have a word directly below
            if(row + word.length < grid.length && grid[row + word.length][col] != null) return false;

            // check the column to the left to make sure there isn't another
            // word running parallel. It is ok if there is a character to the
            // left, only if the character to the right intersects with the
            // current word
            for(var c = col - 1, r = row, i = 0; c >= 0 && r < row + word.length; r++, i++){
                var is_empty = grid[r][c] == null;
                var is_intersection = grid[r][col] != null && normChar(grid[r][col]["char"]) == normChar(word.charAt(i));
                if(!(is_empty || is_intersection)) return false;
            }

            // same deal, but look at the column to the right
            for(var c = col + 1, r = row, i = 0; r < row + word.length && c < grid[r].length; r++, i++){
                var is_empty = grid[r][c] == null;
                var is_intersection = grid[r][col] != null && normChar(grid[r][col]["char"]) == normChar(word.charAt(i));
                if(!(is_empty || is_intersection)) return false;
            }

            // check to make sure we aren't overlapping a char (that doesn't match)
            // or overwriting another word in the same direction, and count intersections
            for(var r = row, i = 0; r < row + word.length; r++, i++){
                if(grid[r][col] != null && grid[r][col]["down"] != null) return false;
                var result = canPlaceCharAt(word.charAt(i), r, col);
                if(result === false) return false;
                intersections += result;
            }
        } else {
            throw "Invalid Direction";
        }
        return intersections;
    };

    // Choose starting direction aligned with device aspect ratio and maxRows/maxCols
    var preferredStartDirection = function(word_len){
        if(maxCols !== null && word_len > maxCols) return "down";
        if(maxRows !== null && word_len > maxRows) return "across";
        if(targetAspectRatio > 1.1) return "across";
        if(targetAspectRatio < 0.9) return "down";
        return Math.floor(Math.random() * 2) ? "across" : "down";
    };

    // Heuristic scoring for candidate placement:
    // rewards more intersections, penalizes bounding-box expansion and aspect ratio deviation
    var scorePlacement = function(intersections, row, col, length, direction){
        var cur_rows = bounds.r_max - bounds.r_min + 1;
        var cur_cols = bounds.c_max - bounds.c_min + 1;
        var cur_area = cur_rows * cur_cols;

        var new_r_min = Math.min(bounds.r_min, row);
        var new_r_max = Math.max(bounds.r_max, direction === "down" ? row + length - 1 : row);
        var new_c_min = Math.min(bounds.c_min, col);
        var new_c_max = Math.max(bounds.c_max, direction === "across" ? col + length - 1 : col);

        var new_rows = new_r_max - new_r_min + 1;
        var new_cols = new_c_max - new_c_min + 1;
        var added_area = (new_rows * new_cols) - cur_area;

        var new_ratio = new_cols / new_rows;
        var ratio_penalty = Math.abs(Math.log(new_ratio / targetAspectRatio)) * 8;

        // Small random jitter allows multi-try runs to explore alternative compact layouts
        var jitter = Math.random() * 1.5;

        return (intersections * 12) - (added_area * 0.6) - ratio_penalty + jitter;
    };

    var findPositionForWord = function(word){
        // check the char_index for every letter, and see if we can put it there in a direction
        var best = null;
        var best_score = -Infinity;

        for(var i = 0; i < word.length; i++){
            var possible_locations_on_grid = char_index[normChar(word.charAt(i))];
            if(!possible_locations_on_grid) continue;
            for(var j = 0; j < possible_locations_on_grid.length; j++){
                var point = possible_locations_on_grid[j];
                var r = point["row"];
                var c = point["col"];

                // the c - i, and r - i here compensate for the offset of character in the word
                var intersections_across = canPlaceWordAt(word, r, c - i, "across");
                if(intersections_across !== false && intersections_across > 0){
                    var s_across = scorePlacement(intersections_across, r, c - i, word.length, "across");
                    if(s_across > best_score){
                        best_score = s_across;
                        best = {"intersections" : intersections_across, "row" : r, "col" : c - i, "direction" : "across"};
                    }
                }

                var intersections_down = canPlaceWordAt(word, r - i, c, "down");
                if(intersections_down !== false && intersections_down > 0){
                    var s_down = scorePlacement(intersections_down, r - i, c, word.length, "down");
                    if(s_down > best_score){
                        best_score = s_down;
                        best = {"intersections" : intersections_down, "row" : r - i, "col" : c, "direction" : "down"};
                    }
                }
            }
        }

        return best ? best : false;
    };

    // Fast clear: only resets cells that were actually occupied
    var clear = function(){
        for(var i = 0; i < occupied_cells.length; i++){
            var pt = occupied_cells[i];
            grid[pt["row"]][pt["col"]] = null;
        }
        occupied_cells = [];
        char_index = {};
        bounds.r_min = GRID_ROWS;
        bounds.r_max = -1;
        bounds.c_min = GRID_COLS;
        bounds.c_max = -1;
    };

    // build the grid
    var grid = new Array(GRID_ROWS);
    for(var i = 0; i < GRID_ROWS; i++){
        grid[i] = new Array(GRID_COLS);
        for(var j = 0; j < GRID_COLS; j++){
            grid[i][j] = null;
        }
    }

    // Count character frequency across all words to measure connectivity
    var char_freq = {};
    for(var i = 0; i < cleaned_words.length; i++){
        var seen_in_word = {};
        for(var j = 0; j < cleaned_words[i].length; j++){
            var ch = normChar(cleaned_words[i].charAt(j));
            if(!seen_in_word[ch]){
                seen_in_word[ch] = true;
                char_freq[ch] = (char_freq[ch] || 0) + 1;
            }
        }
    }

    // build the element list with composite priority score:
    // connectivity * 2 + word length (long, well-connected phrases build the skeleton;
    // short 2-char words naturally fill gaps at the end)
    var word_elements = [];
    for(var i = 0; i < cleaned_words.length; i++){
        var w = cleaned_words[i];
        if(w.length === 0) continue;
        var connectivity = 0;
        for(var j = 0; j < w.length; j++){
            var ch = normChar(w.charAt(j));
            if(char_freq[ch] > 1) connectivity += (char_freq[ch] - 1);
        }
        var score = connectivity * 2 + w.length;
        word_elements.push(new WordElement(w, i, score));
    }

    // Sort descending by composite score (tie-break by length)
    word_elements.sort(function(a, b){
        if(b.score !== a.score) return b.score - a.score;
        return b.word.length - a.word.length;
    });
}

var CrosswordUtils = {
    PATH_TO_PNGS_OF_NUMBERS : "numbers/",

    toHtml : function(grid, show_answers){
        if(grid == null) return;
        var html = [];
        html.push("<table class='crossword'>");
        var label = 1;
        for(var r = 0; r < grid.length; r++){
            html.push("<tr>");
            for(var c = 0; c < grid[r].length; c++){
                var cell = grid[r][c];
                var char, css_class;
                var is_start_of_word = false;
                if(cell == null){
                    char = "&nbsp;";
                    css_class = "no-border";
                } else {
                    char = cell["char"];
                    css_class = "";
                    is_start_of_word = Boolean((cell["across"] && cell["across"]["is_start_of_word"]) || (cell["down"] && cell["down"]["is_start_of_word"]));
                }

                if(is_start_of_word){
                    var img_url = CrosswordUtils.PATH_TO_PNGS_OF_NUMBERS + label + ".png";
                    html.push("<td class='" + css_class + "' title='" + r + ", " + c + "' style=\"background-image:url('" + img_url + "')\">");
                    label++;
                } else {
                    html.push("<td class='" + css_class + "' title='" + r + ", " + c + "'>");
                }

                if(show_answers){
                    html.push(char);
                } else {
                    html.push("&nbsp;");
                }
                html.push("</td>");
            }
            html.push("</tr>");
        }
        html.push("</table>");
        return html.join("\n");
    }
};
